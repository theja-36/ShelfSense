/**
 * CJ webhook verification and parsing. CJ signs the raw body:  sign = Base64(HMAC-SHA256(key = openId, message = raw body)).
 * Only the worker holds the key. Nothing here trusts the message: it yields product / variant ids that are merely hints.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifySignature(openId: string, rawBody: string, sign: string): boolean {
  if (!openId) return false;
  const expected = createHmac("sha256", openId).update(rawBody, "utf8").digest();
  const given = Buffer.from(sign, "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_IDS = 500;

export interface WebhookRefs { type: string; pids: string[]; vids: string[] }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Pulls product / variant ids out of a (verified) message. Returns null when it is not a message at all.
 * Tolerates trailing commas (CJ's own documented VARIANT sample has one). Order / logistics and other topics yield no ids.
 */
export function parseMessage(rawBody: string): WebhookRefs | null {
  let msg: unknown;
  try { msg = JSON.parse(rawBody); }
  catch {
    try { msg = JSON.parse(rawBody.replace(/,\s*([}\]])/g, "$1")); } catch { return null; }
  }
  if (!isObject(msg) || typeof msg.type !== "string") return null;
  const type = msg.type.toUpperCase().slice(0, 40);
  const pids = new Set<string>();
  const vids = new Set<string>();
  const add = (set: Set<string>, v: unknown) => { if (typeof v === "string" && ID.test(v) && set.size < MAX_IDS) set.add(v); };
  const params = msg.params;
  if ((type === "PRODUCT" || type === "VARIANT") && isObject(params)) {
    add(pids, params.pid);
    add(vids, params.vid);
  } else if (type === "STOCK" && isObject(params)) {
    // { "<vid>": [ { vid, countryCode, storageNum, ... } ] }
    for (const [key, rows] of Object.entries(params)) {
      if (!Array.isArray(rows)) continue;
      add(vids, key);
      for (const row of rows.slice(0, 50)) if (isObject(row)) add(vids, row.vid);
    }
  }
  return { type, pids: [...pids], vids: [...vids] };
}
