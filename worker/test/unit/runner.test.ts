import { describe, expect, it } from "vitest";
import { LeaseLostError } from "../../src/db.js";
import { Runner, type Handler } from "../../src/runner.js";
import { FakeDb, JOB, captureLogger, sleep, until } from "./helpers.js";

function make(db: FakeDb, handler: Handler, o: Partial<ConstructorParameters<typeof Runner>[0]> = {}) {
  const lg = captureLogger();
  const runner = new Runner({ db, handlers: { validate: handler }, log: lg.log, workerId: "w1", version: "t", leaseSeconds: 60, heartbeatMs: 20, pollMs: 5, maintMs: 60_000, nodeHeartbeatMs: 60_000, refreshScanMs: 60_000, ...o });
  return { runner, lg };
}

describe("Runner", () => {
  it("claims, runs, completes", async () => {
    const db = new FakeDb(); db.queue.push(JOB); let ran = 0;
    const { runner } = make(db, async () => { ran++; return { kind: "complete" }; });
    await runner.start(); await until(() => db.of("complete").length === 1); await runner.stop();
    expect(ran).toBe(1); expect(db.of("fail").length).toBe(0);
    expect((db.of("complete")[0]!.args[0] as { claimToken: string }).claimToken).toBe(JOB.claimToken);
  });
  it("reports a handler failure outcome exactly as given (without the discriminator)", async () => {
    const db = new FakeDb(); db.queue.push(JOB);
    const { runner } = make(db, async () => ({ kind: "fail", code: "invalid_credentials", message: "nope", retryable: false }));
    await runner.start(); await until(() => db.of("fail").length === 1); await runner.stop();
    expect(db.of("fail")[0]!.args[1]).toEqual({ code: "invalid_credentials", message: "nope", retryable: false });
  });
  it("a crashing handler burns an attempt, with a generic message", async () => {
    const db = new FakeDb(); db.queue.push(JOB);
    const { runner, lg } = make(db, async () => { throw new Error("kaboom CJUser1@api@secretsecretsecret"); });
    await runner.start(); await until(() => db.of("fail").length === 1); await runner.stop();
    expect(db.of("fail")[0]!.args[1]).toMatchObject({ code: "worker_error", retryable: true, burnAttempt: true });
    expect(JSON.stringify(db.of("fail")[0]!.args)).not.toContain("secretsecret"); expect(lg.text()).not.toContain("secretsecret");
  });
  it("an unsupported job kind fails without retry", async () => {
    const db = new FakeDb(); db.queue.push({ ...JOB, kind: "token_refresh" });
    const { runner } = make(db, async () => ({ kind: "complete" }));
    await runner.start(); await until(() => db.of("fail").length === 1); await runner.stop();
    expect(db.of("fail")[0]!.args[1]).toMatchObject({ code: "unsupported_kind", retryable: false });
  });
  it("heartbeats while the job runs", async () => {
    const db = new FakeDb(); db.queue.push(JOB);
    const { runner } = make(db, async () => { await sleep(120); return { kind: "complete" }; });
    await runner.start(); await until(() => db.of("complete").length === 1); await runner.stop();
    expect(db.of("heartbeat").length).toBeGreaterThanOrEqual(3);
  });
  it("lease lost (heartbeat alive=false): aborts the handler and DISCARDS the result — no complete, no fail", async () => {
    const db = new FakeDb(); db.queue.push(JOB); db.hb = async () => ({ alive: false, shouldCancel: false });
    let aborted = false;
    const { runner } = make(db, async ({ signal }) => { await new Promise<void>((_r, rej) => signal.addEventListener("abort", () => { aborted = true; rej(signal.reason); })); return { kind: "complete" }; });
    await runner.start(); await until(() => aborted); await sleep(30); await runner.stop();
    expect(db.of("complete").length + db.of("fail").length + db.of("release").length).toBe(0);
  });
  it("cancellation (should_cancel): aborts and reports a non-retryable 'cancelled' failure", async () => {
    const db = new FakeDb(); db.queue.push(JOB); db.hb = async () => ({ alive: true, shouldCancel: true });
    const { runner } = make(db, async ({ signal }) => { await new Promise<void>((_r, rej) => signal.addEventListener("abort", () => rej(signal.reason))); return { kind: "complete" }; });
    await runner.start(); await until(() => db.of("fail").length === 1); await runner.stop();
    expect(db.of("fail")[0]!.args[1]).toMatchObject({ code: "cancelled", retryable: false });
  });
  it("a LeaseLostError thrown by the handler (fenced write refused) discards the result", async () => {
    const db = new FakeDb(); db.queue.push(JOB);
    const { runner } = make(db, async () => { throw new LeaseLostError("lease_lost"); });
    await runner.start(); await until(() => db.of("claim").length >= 2); await runner.stop();
    expect(db.of("complete").length + db.of("fail").length).toBe(0);
  });
  it("a fenced write refused BECAUSE THE JOB WAS CANCELLED (or the connection removed) closes the job as cancelled right away", async () => {
    const db = new FakeDb(); db.queue.push(JOB);
    const { runner } = make(db, async () => { throw new LeaseLostError("job_cancelled"); });
    await runner.start(); await until(() => db.of("fail").length >= 1); await runner.stop();
    expect(db.of("fail")[0]!.args[1]).toMatchObject({ code: "cancelled", retryable: false });
    expect(db.of("complete")).toHaveLength(0);
  });
  it("graceful shutdown aborts the running job and RELEASES it (no attempt burned)", async () => {
    const db = new FakeDb(); db.queue.push(JOB); let started = false;
    const { runner } = make(db, async ({ signal }) => { started = true; await new Promise<void>((_r, rej) => signal.addEventListener("abort", () => rej(signal.reason))); return { kind: "complete" }; });
    await runner.start(); await until(() => started); await runner.stop();
    expect(db.of("release").length).toBe(1); expect(db.of("complete").length + db.of("fail").length).toBe(0); expect(db.of("close").length).toBe(1);
  });
  it("stop() is idempotent and stops claiming", async () => {
    const db = new FakeDb(); const { runner } = make(db, async () => ({ kind: "complete" }));
    await runner.start(); await runner.stop(); await runner.stop();
    const n = db.of("claim").length; await sleep(40); expect(db.of("claim").length).toBe(n);
  });
  it("survives database errors while claiming: backs off, then recovers and runs the job", async () => {
    const db = new FakeDb(); db.claimErrors = 3; db.queue.push(JOB);
    const { runner, lg } = make(db, async () => ({ kind: "complete" }));
    await runner.start(); await until(() => db.of("complete").length === 1, 10_000); await runner.stop();
    expect(lg.text()).toContain("claim failed");
  });
  it("heartbeat failures long enough to endanger the lease abort the job as lost", async () => {
    const db = new FakeDb(); db.queue.push(JOB); db.hb = async () => { throw new Error("db down"); };
    let aborted = false;
    const { runner } = make(db, async ({ signal }) => { await new Promise<void>((_r, rej) => signal.addEventListener("abort", () => { aborted = true; rej(signal.reason); })); return { kind: "complete" }; }, { leaseSeconds: 1, heartbeatMs: 100 });
    await runner.start(); await until(() => aborted, 3000); await runner.stop();
    expect(db.of("complete").length).toBe(0);
  });
  it("start() fails loudly when the DB role is not a registered node", async () => {
    const db = new FakeDb(); db.workerHeartbeat = async () => { throw Object.assign(new Error("insufficient privilege"), { code: "42501" }); };
    const { runner } = make(db, async () => ({ kind: "complete" }));
    await expect(runner.start()).rejects.toThrow("insufficient privilege");
  });
  it("runs maintenance: reap, expire stale verifications, token refresh scan", async () => {
    const db = new FakeDb(); const { runner } = make(db, async () => ({ kind: "complete" }), { maintMs: 10, refreshScanMs: 10 });
    await runner.start(); await until(() => db.of("reap").length >= 1 && db.of("expireStale").length >= 1 && db.of("enqueueDueRefreshes").length >= 1); await runner.stop();
  });
});

describe("Runner: giving way", () => {
  it("a yielding job is put back at once: not completed, not failed", async () => {
    const db = new FakeDb(); db.queue.push({ ...JOB, kind: "saved_search" });
    const { runner } = make(db, async () => ({ kind: "complete" }), { handlers: { saved_search: async () => ({ kind: "yield" }) } });
    await runner.start(); await until(() => db.of("release").length === 1); await runner.stop();
    expect(db.of("release")[0]!.args[1]).toBe(0);
    expect(db.of("complete").length + db.of("fail").length).toBe(0);
  });
});
