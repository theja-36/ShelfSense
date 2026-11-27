import pino, { type Logger, type DestinationStream } from "pino";
import { scrub, redactText } from "./redact.js";

export type Log = Logger;

/**
 * Structured logger with redaction on EVERY call: strings go through redactText, objects through scrub()
 * (sensitive key names are masked, errors reduced to name/code/message). Nothing reaches the output unscrubbed.
 */
export function createLogger(level = "info", destination?: DestinationStream): Log {
  const opts = {
    level,
    base: { svc: "arcatic-worker" },
    timestamp: pino.stdTimeFunctions.isoTime,
    hooks: {
      logMethod(this: Logger, args: unknown[], method: (...a: unknown[]) => void) {
        const safe = args.map((a) => (typeof a === "string" ? redactText(a) : scrub(a)));
        method.apply(this, safe as unknown[]);
      },
    },
    formatters: { level: (label: string) => ({ level: label }) },
  };
  return harden(destination ? pino(opts, destination) : pino(opts));
}

/** child() bindings are serialised WITHOUT going through the logMethod hook, so they are scrubbed here (recursively). */
function harden(l: Logger): Logger {
  const original = l.child.bind(l);
  l.child = ((bindings: Record<string, unknown>, options?: unknown) => harden((original as unknown as (b: unknown, o?: unknown) => Logger)(scrub(bindings) as Record<string, unknown>, options))) as unknown as Logger["child"];
  return l;
}
