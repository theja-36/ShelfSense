/**
 * S9a: `npm run record-cj` from worker/. Asks for the CJ API key at a hidden prompt and records read-only answers into
 * ../cj-recordings/ (not tracked by git). The key is never taken from a file, an argument or an environment variable.
 * `npm run record-cj-more` is the second set of calls (stock and new products).
 */
import { fileURLToPath } from "node:url";
import { REAL_CJ_BASE_URL, resolveCjBaseUrl } from "../src/config.js";
import { POINT_CAP, SECOND_POINT_CAP, recordCj } from "./record-cj-lib.js";

function askHidden(prompt: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) return Promise.reject(new Error("Run this in a terminal window, so the key can be typed without being shown."));
  process.stdout.write(prompt);
  input.setRawMode(true);
  input.setEncoding("utf8");
  input.resume();
  return new Promise((resolve) => {
    let typed = "";
    const done = () => { input.setRawMode(false); input.pause(); input.off("data", onData); process.stdout.write("\n"); };
    const onData = (chunk: string) => {
      for (const ch of chunk.replace(/\u001b\[[0-9;]*[~A-Za-z]/g, "")) {
        if (ch === "\u0003") { done(); process.exit(130); }
        if (ch === "\r" || ch === "\n") { done(); resolve(typed.trim()); return; }
        if (ch === "\u007f" || ch === "\b") typed = typed.slice(0, -1);
        else if (ch >= " ") typed += ch;
      }
    };
    input.on("data", onData);
  });
}

async function main(): Promise<void> {
  // the only argument is which set of calls; anything else is refused without being repeated, in case it is the key
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--more")) throw new Error("Put nothing after the command. The key is asked for at a hidden prompt. Nothing was sent.");
  const second = args.length === 1;
  // only the real CJ or, for testing this script, a mock on this computer
  const override = process.env.CJ_RECORD_BASE_URL;
  const baseUrl = override ? resolveCjBaseUrl(override, { allowTest: "1" }) : REAL_CJ_BASE_URL;
  console.log([
    `This asks ${baseUrl === REAL_CJ_BASE_URL ? "the real CJ API" : "a local test server"} a few read-only questions: ${second
      ? "sign in, the stock of two products, searches for newly listed products, a search that should find nothing."
      : "sign in, renew the token, categories, searches, a few products."}`,
    `It uses CJ points (${second ? `about 170, never more than ${SECOND_POINT_CAP}` : `about 240, never more than ${POINT_CAP}`}). It does not log out, change settings, set up alerts or place orders.`,
    "Your key is not shown, saved or sent anywhere except to CJ. Press Ctrl-C to stop.",
    "",
  ].join("\n"));
  const apiKey = await askHidden("CJ API key: ");
  if (apiKey.length > 200 || !/^\S+@api@\S+$/.test(apiKey)) throw new Error("That does not look like a CJ API key (it contains @api@). Nothing was sent.");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = fileURLToPath(new URL(`../../cj-recordings/${stamp}${second ? "-more" : ""}/`, import.meta.url));
  const result = await recordCj({ apiKey, baseUrl, outDir, say: (l) => console.log(l), set: second ? "second" : "first" });
  console.log(`\n${result.ok ? "Done." : "Stopped early; what was learned is still saved."} Points accounted for: ${result.pointsPlanned}.`);
  if (result.stopped) console.log(result.stopped);
  console.log(`Saved in: ${outDir}\nOpen report.md there first.`);
  if (!result.ok) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "The recording failed.");
  process.exitCode = 1;
});
