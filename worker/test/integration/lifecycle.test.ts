/** S3 lifecycle against a real worker: rotate, re-verify and disconnect while the worker is busy. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import { admin, cleanup, connect, connOf, createNode, disconnectAs, jobIs, jobOf, LogSink, publicTablesContain, recheckAs, rotateAs, secretKinds, startWorker, vaultContains, waitFor, type NodeRole } from "./helpers.js";

let mock: MockCj; let node: NodeRole; let runner: Runner; const sink = new LogSink();
const status = async (id: string) => (await connOf(id))!.status as string;
const active = (id: string) => waitFor("active", async () => (await status(id)) === "active", 30_000);

beforeAll(async () => { await cleanup(); mock = await startMockCj(0); node = await createNode("life"); runner = await startWorker(node, mock.url, sink); });
afterAll(async () => { await runner?.stop(); mock?.releaseHangs(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 }); });

describe("lifecycle with a running worker", () => {
  it("rotate to a working key: verified again, the old key and old tokens are gone from Vault, a fresh token set exists", async () => {
    const c = await connect("mockok", { cjUser: "CJUserRot1" });
    await active(c.connectionId); await jobIs(c.connectionId, "succeeded");
    const [before] = await admin<{ v: string }[]>`select decrypted_secret v from vault.decrypted_secrets where name like ${"conn:" + c.connectionId + ":tokens:%"}`;
    const newKey = "CJUserRot1@api@mockokROTATED" + "a1b2c3d4e5f6a7b8";
    await rotateAs(c, newKey);
    expect(await status(c.connectionId)).toBe("verifying");
    expect(await secretKinds(c.connectionId)).toEqual(["api_key"]);              // old tokens/webhook key destroyed immediately
    expect(await vaultContains(c.key)).toBe(0);                                  // the old API key is gone
    await waitFor("re-verified", async () => (await status(c.connectionId)) === "active", 30_000);
    expect(await secretKinds(c.connectionId)).toEqual(["api_key", "tokens", "webhook_key"]);
    expect(await vaultContains(newKey)).toBe(1);
    const [after] = await admin<{ v: string }[]>`select decrypted_secret v from vault.decrypted_secrets where name like ${"conn:" + c.connectionId + ":tokens:%"}`;
    expect(after!.v).not.toBe(before!.v);
    expect((await admin`select version from public.connection_secrets where connection_id = ${c.connectionId} and kind = 'api_key'`)[0]!.version).toBe(2);
  });

  it("rotate to a key CJ rejects: the connection shows invalid_credentials (the old key was already replaced)", async () => {
    const c = await connect("mockok", { cjUser: "CJUserRot2" });
    await active(c.connectionId);
    await rotateAs(c, "CJUserRot2@api@mockinvalidNEWKEY0123456789");
    await waitFor("rejected", async () => (await status(c.connectionId)) === "invalid_credentials", 30_000);
    expect(await secretKinds(c.connectionId)).toEqual(["api_key"]);
  });

  it("check again: from an error state the stored key is verified once CJ answers", async () => {
    const c = await connect("mockbadshape", { cjUser: "CJUserRe1" });
    await waitFor("job failed or retrying", async () => Number((await jobOf(c.connectionId))!.attempts) >= 1);
    // make it terminal: the user fixes nothing, but CJ is fine now — simulate by clearing the job and re-verifying with a good stored key
    await admin`update public.sync_jobs set status = 'cancelled', finished_at = now(), created_at = now() - interval '1 minute' where connection_id = ${c.connectionId} and status = 'queued'`;
    await waitFor("job idle", async () => (await jobOf(c.connectionId))!.status !== "running");
    await admin`update public.connections set status = 'error' where id = ${c.connectionId}`;
    // replace the (malformed-response) key with a good one directly in the vault is not something a user can do, so use rotate, then check-again on the result
    await rotateAs(c, "CJUserRe1@api@mockokRECHECK0123456789");
    await active(c.connectionId);
    await admin`update public.connections set status = 'error', status_message = 'stale' where id = ${c.connectionId}`;
    await admin`update public.sync_jobs set created_at = now() - interval '1 minute' where connection_id = ${c.connectionId}`;
    await recheckAs(c);
    expect(await status(c.connectionId)).toBe("verifying");
    await active(c.connectionId);
    expect((await connOf(c.connectionId))!.status_message).toBeNull();
  });

  it("disconnect while the worker is mid-validation: wiped now, the late worker cannot resurrect anything, the job ends cancelled", async () => {
    mock.reset();
    const c = await connect("mockhang", { cjUser: "CJUserDis1" });
    await waitFor("job running", async () => (await jobOf(c.connectionId))!.status === "running", 20_000);
    await disconnectAs(c);
    expect(await secretKinds(c.connectionId)).toEqual([]);                       // immediately: no credentials
    expect(await vaultContains(c.key)).toBe(0);
    expect(await status(c.connectionId)).toBe("disconnected");
    mock.releaseHangs();                                                         // CJ answers; the worker now tries to carry on
    const j = await jobIs(c.connectionId, "cancelled");
    expect(j).toMatchObject({ claims: 1 });
    expect(await secretKinds(c.connectionId)).toEqual([]);                       // no tokens were written afterwards
    expect(await status(c.connectionId)).toBe("disconnected");
    const [p] = await admin<{ fp: string | null; node: string | null }[]>`select account_fingerprint fp, worker_node_id node from public.connection_private where connection_id = ${c.connectionId}`;
    expect(p).toEqual({ fp: null, node: null });
  });

  it("disconnecting an active connection frees its CJ account for another workspace, and the history row is clean", async () => {
    const a = await connect("mockok", { cjUser: "CJUserDis2" });
    await active(a.connectionId);
    await disconnectAs(a);
    expect(await secretKinds(a.connectionId)).toEqual([]);
    const b = await connect("mockok", { cjUser: "CJUserDis2" });                 // same CJ account, different workspace
    await active(b.connectionId);                                                // no connection_conflict: the fingerprint was released
    expect(await jobIs(b.connectionId, "succeeded")).toBeTruthy();
    const [row] = await admin<{ key_hint: string | null; status_message: string | null }[]>`select key_hint, status_message from public.connections where id = ${a.connectionId}`;
    expect(row).toEqual({ key_hint: null, status_message: null });
  });

  it("no secret appears in the worker log or any public table after all of that", async () => {
    const logs = sink.text();
    expect(logs.length).toBeGreaterThan(500);
    expect(logs).not.toMatch(/mocktok-|mockref-|@api@|ROTATED/);
    expect(await publicTablesContain(/mocktok-|mockref-|@api@/)).toBe(0);
  });
});
