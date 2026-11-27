/**
 * Receiver for CJ change alerts. The web tier CANNOT verify them (only the sync engine may read the signing key): it checks the
 * shape, hands the exact bytes and the signature to inbox_insert_webhook, and answers 200. It always answers 200, quickly —
 * CJ closes a topic whose success rate drops, and a caller must learn nothing about which address or connection exists.
 */
import { rateLimit } from "../rate-limit";

export const MAX_WEBHOOK_BYTES = 65_536;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PATH_TOKEN = /^[0-9a-f]{36}$/;
const SIGN = /^[A-Za-z0-9+/]{43}=$/;

export interface WebhookMessage { connectionId: string; pathToken: string; sign: string; body: string }

/** The body as text, byte-for-byte (the signature covers these bytes). null = too large or not UTF-8. */
export async function readBodyText(request: Request, maxBytes = MAX_WEBHOOK_BYTES): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}

export async function receiveCjWebhook(request: Request, params: { connectionId: string; token: string }, store: (m: WebhookMessage) => Promise<void>): Promise<Response> {
  const accepted = () => new Response(null, { status: 200 });
  try {
    const sign = request.headers.get("sign") ?? "";
    if (!UUID.test(params.connectionId) || !PATH_TOKEN.test(params.token) || !SIGN.test(sign)) return accepted();
    // CJ delivers every account's alerts from a few addresses, so the limit is per connection (the database enforces its own too)
    if (!rateLimit(`wh:${params.connectionId}`, 240, 60_000).ok || !rateLimit("wh:all", 6000, 60_000).ok) return accepted();
    const body = await readBodyText(request);
    if (body === null || body.length < 2) return accepted();
    await store({ connectionId: params.connectionId, pathToken: params.token, sign, body });
  } catch { /* never an error to the caller; a lost alert is covered by the next scheduled update */ }
  return accepted();
}
