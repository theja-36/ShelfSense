/**
 * Mock Anthropic API for local development and tests. NOT a real service: no real key is ever needed or sent anywhere.
 *
 * No real Anthropic call has ever been recorded, so nothing here is verified against the real API.
 * @data documented: request and response shapes, error types and statuses, from Anthropic's API docs.
 * @data invented: the written listings, token counts, and the failure markers below.
 *
 * Two calls exist: GET /v1/models (the free key check) and POST /v1/messages (writing a listing, billed on the real API).
 * Behaviour is chosen by a marker inside the (fake) key,
 * e.g.  sk-ant-api03-mockrevoked-abc123 :
 *   (default)       200, one model
 *   mockrevoked     401 authentication_error, whose message echoes the key (to prove nothing of it is stored)
 *   mockforbidden   403 permission_error        mockbilling   402 billing_error
 *   mock429         429 with retry-after: 1, twice, then OK
 *   mock529         529 overloaded, always      mockflaky     529 twice, then OK
 *   mockhang        never answers               mockslow      2 s delay
 *   mockhtml        200 text/html (a captive portal)
 *   mockredirect    302 to /elsewhere (the engine must not follow it)
 * Markers that pass the key check and only change writing (POST /v1/messages):
 *   mockrejectwrite 401           mockbroke      400 "credit balance is too low"
 *   mockwait        429 with retry-after: 1 once, then OK
 *   mock500         500 api_error                mockcut     reads the request, then drops the connection
 *   mockhangwrite   never answers                mockslowwrite  answers after 2 s
 *   mockrefuse      stop_reason refusal          mocktrunc   stop_reason max_tokens
 *   mockjunk        200 whose text is not the listing JSON
 *   mockclaims      a listing full of claims the checks must flag
 *   mockfallback    declined once, then written by a backup model (two attempts in usage)
 * GET /__stats shows what was called (header NAMES only, never values; the beta header's value).
 */
import { createServer, type Server, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

export interface MockCall { method: string; path: string; headers: string[]; version: string | undefined; beta: string | undefined; marker: string; at: number; body?: Record<string, unknown> }
export interface MockAnthropic { url: string; port: number; calls(): MockCall[]; reset(): void; close(): Promise<void> }

// the writing-only markers come first: "mockhangwrite" must not be read as "mockhang"
const WRITE_MARKERS = ["mockrejectwrite", "mockbroke", "mockwait", "mock500", "mockcut", "mockhangwrite", "mockslowwrite", "mockrefuse", "mocktrunc", "mockjunk", "mockclaims", "mockfallback"];
const MARKERS = ["mockrevoked", "mockforbidden", "mockbilling", "mock429", "mock529", "mockflaky", "mockhang", "mockslow", "mockhtml", "mockredirect"];

const MODEL = "claude-sonnet-5-5";
const attempt = (type: string, model: string, input: number, output: number) =>
  ({ type, model, input_tokens: input, output_tokens: output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cache_creation: null });
const answer = (content: unknown[], stop: string, iterations: ReturnType<typeof attempt>[], model = MODEL) => {
  const last = iterations[iterations.length - 1]!;
  return {
    id: "msg_mock", type: "message", role: "assistant", model, content, stop_reason: stop, stop_sequence: null,
    stop_details: stop === "refusal" ? { type: "refusal", category: "general_harms", explanation: null } : null,
    usage: { input_tokens: last.input_tokens, output_tokens: last.output_tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations },
  };
};

/** A plausible listing built only from the facts in the request, as a careful model would write it. */
function listing(body: Record<string, unknown>, claims: boolean) {
  const user = String((body.messages as { content: string }[] | undefined)?.[0]?.content ?? "");
  let facts: { title?: string; options?: string[]; weight_grams?: number } = {};
  try { facts = JSON.parse(user.slice(user.indexOf("{"))); } catch { /* leave empty */ }
  const name = (facts.title ?? "Product").slice(0, 60);
  return {
    audience: "People who like a tidy desk and want one simple thing that does its job.",
    title: claims ? `Best selling waterproof ${name}` : name,
    paragraphs: claims
      ? ["Free shipping and a 30-day money-back guarantee. Relieves stress.", "Visit www.example.com for <b>more</b>."]
      : [`A ${name.toLowerCase()} for the desk or shelf.`, "A straightforward piece that is easy to put to use."],
    bullets: [
      ...(facts.options?.length ? [`Choose from: ${facts.options.slice(0, 5).join(", ")}`] : ["One style"]),
      ...(facts.weight_grams ? [`Weight: ${facts.weight_grams} g`] : []),
      claims ? "Works with iPhone and holds 999 kg" : "Simple to place where you need it",
    ],
    search_title: name,
    search_description: `${name} for the desk or shelf. See the options and details.`,
    tags: ["desk", "home", name.toLowerCase().split(" ")[0] ?? "item"],
    image_alt: name,
  };
}

export async function startMockAnthropic(port = 0): Promise<MockAnthropic> {
  let calls: MockCall[] = [];
  const counts = new Map<string, number>();
  const hanging = new Set<ServerResponse>();
  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
  const fail = (res: ServerResponse, status: number, type: string, message: string, headers: Record<string, string> = {}) =>
    send(res, status, { type: "error", error: { type, message } }, headers);

  const written = new Map<string, number>();
  const write = (res: ServerResponse, marker: string, body: Record<string, unknown>, key: string) => {
    const seen = (written.get(key) ?? 0) + 1;
    written.set(key, seen);
    const text = (v: unknown) => ({ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) });
    const ok = (claims = false) => send(res, 200, answer([text(listing(body, claims))], "end_turn", [attempt("message", MODEL, 900, 600)]));
    switch (marker) {
      case "mockrevoked": case "mockrejectwrite": return fail(res, 401, "authentication_error", `invalid x-api-key ${key}`);
      case "mockforbidden": return fail(res, 403, "permission_error", "not allowed");
      case "mockbilling": return fail(res, 402, "billing_error", "billing problem");
      case "mockbroke": return fail(res, 400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.");
      case "mockwait": return seen === 1 ? fail(res, 429, "rate_limit_error", "slow down", { "retry-after": "1" }) : ok();
      case "mock529": return fail(res, 529, "overloaded_error", "overloaded");
      case "mock500": return fail(res, 500, "api_error", "internal");
      case "mockcut": return res.socket?.destroy();
      case "mockhang": case "mockhangwrite": hanging.add(res); return;
      case "mockslow": case "mockslowwrite": setTimeout(() => ok(), 2000); return;
      case "mockrefuse": return send(res, 200, answer([], "refusal", [attempt("message", MODEL, 500, 3)]));
      case "mocktrunc": return send(res, 200, answer([text('{"title":"Half')], "max_tokens", [attempt("message", MODEL, 900, 4000)]));
      case "mockjunk": return send(res, 200, answer([text("Sure! Here is your listing.")], "end_turn", [attempt("message", MODEL, 900, 20)]));
      case "mockclaims": return ok(true);
      case "mockfallback": return send(res, 200, answer(
        [{ type: "fallback", from: { model: MODEL }, to: { model: "claude-sonnet-5" } }, text(listing(body, false))], "end_turn",
        [attempt("message", MODEL, 800, 0), attempt("fallback_message", "claude-sonnet-5", 800, 600)], "claude-sonnet-5"));
      case "mockhtml": res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>sign in to the wifi</html>");
      case "mockredirect": res.writeHead(302, { location: "/elsewhere" }); return res.end();
      default: return ok();
    }
  };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://mock");
    if (url.pathname === "/__stats") return send(res, 200, { calls: calls.map(({ body: _body, ...c }) => c) });
    const key = String(req.headers["x-api-key"] ?? "");
    const marker = WRITE_MARKERS.find((m) => key.includes(m)) ?? MARKERS.find((m) => key.includes(m)) ?? (key.startsWith("sk-ant-") ? "ok" : "none");
    const call: MockCall = { method: req.method ?? "", path: url.pathname, headers: Object.keys(req.headers).sort(), version: req.headers["anthropic-version"] as string | undefined, beta: req.headers["anthropic-beta"] as string | undefined, marker, at: Date.now() };
    calls.push(call);
    const seen = (counts.get(key) ?? 0) + 1;
    counts.set(key, seen);
    const ok = () => send(res, 200, { data: [{ type: "model", id: "claude-opus-5-5", display_name: "Mock model", created_at: "2026-01-01T00:00:00Z" }], has_more: true, first_id: "claude-opus-5-5", last_id: "claude-opus-5-5" });

    const writing = req.method === "POST" && url.pathname === "/v1/messages";
    if (!writing && (req.method !== "GET" || url.pathname !== "/v1/models")) return fail(res, 404, "not_found_error", "not found");
    if (marker === "none") return fail(res, 401, "authentication_error", "invalid x-api-key");
    if (writing) {
      let raw = "";
      req.on("data", (c: Buffer) => { raw += c.toString(); if (raw.length > 100_000) req.destroy(); });
      req.on("end", () => {
        let body: Record<string, unknown> = {};
        try { body = JSON.parse(raw); } catch { return fail(res, 400, "invalid_request_error", "bad json"); }
        call.body = body;
        write(res, marker, body, key);
      });
      return;
    }
    switch (marker) {
      case "mockrevoked": return fail(res, 401, "authentication_error", `invalid x-api-key ${key}`);
      case "mockforbidden": return fail(res, 403, "permission_error", "not allowed");
      case "mockbilling": return fail(res, 402, "billing_error", "billing problem");
      case "mock429": return seen <= 2 ? fail(res, 429, "rate_limit_error", "slow down", { "retry-after": "1" }) : ok();
      case "mock529": return fail(res, 529, "overloaded_error", "overloaded");
      case "mockflaky": return seen <= 2 ? fail(res, 529, "overloaded_error", "overloaded") : ok();
      case "mockhang": hanging.add(res); return;
      case "mockslow": setTimeout(ok, 2000); return;
      case "mockhtml": res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>sign in to the wifi</html>");
      case "mockredirect": res.writeHead(302, { location: "/elsewhere" }); return res.end();
      default: return ok();
    }
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actual = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${actual}`, port: actual,
    calls: () => calls,
    reset: () => { calls = []; counts.clear(); written.clear(); },
    close: () => new Promise<void>((resolve) => { hanging.forEach((r) => { try { r.destroy(); } catch { /* */ } }); server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

// `npm run mock-anthropic` -> listens on 127.0.0.1:8898
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMockAnthropic(Number(process.env.MOCK_ANTHROPIC_PORT ?? 8898)).then((m) => console.log(`mock Anthropic listening on ${m.url}  (stats: ${m.url}/__stats)`));
}
