import type { InboxMessage, QueueDb } from "../db.js";
import type { Log } from "../log.js";
import { registerSecret, safeError } from "../redact.js";
import type { Suppliers } from "../suppliers/set.js";

const BATCH = 100;
const MAX_BATCHES = 5;

/**
 * Drains this node's webhook inbox: verify each raw message with its connection's key, the way its supplier signs, then record
 * which TRACKED products it mentions. Message content is never stored beyond the inbox row (cleared on resolve) and never logged.
 */
export async function processInbox(db: QueueDb, log: Log, suppliers: Suppliers): Promise<{ accepted: number; rejected: number; hinted: number }> {
  const totals = { accepted: 0, rejected: 0, hinted: 0 };
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const pending = await db.inboxPending(BATCH);
    const byConnection = new Map<string, InboxMessage[]>();
    for (const m of pending) byConnection.set(m.connectionId, [...(byConnection.get(m.connectionId) ?? []), m]);
    let resolved = 0;
    for (const [connectionId, messages] of byConnection) {
      try {
        // one decrypt per connection per pass
        const key = await db.readSecret(connectionId, "webhook_key");
        registerSecret(key);
        for (const m of messages) {
          const alerts = suppliers.get(m.provider)?.alerts;                // an unknown supplier's message is rejected
          const refs = alerts && key && alerts.verify(key, m.body, m.sign) ? alerts.parse(m.body) : null;
          const hinted = await db.inboxResolve(m.id, refs !== null, refs?.pids ?? [], refs?.vids ?? []);
          resolved++;
          if (refs) { totals.accepted++; totals.hinted += hinted; } else totals.rejected++;
        }
      } catch (err) {
        // one broken connection never blocks the others; its messages stay pending and expire after a day
        log.warn({ err: safeError(err), connection: connectionId }, "webhook inbox: connection skipped");
      }
    }
    if (pending.length < BATCH || resolved === 0) break;
  }
  return totals;
}
