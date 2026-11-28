import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const TEST_DIR = fileURLToPath(new URL("..", import.meta.url));
const LABELS = ["recorded", "documented", "invented"];

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const mockDirs = readdirSync(TEST_DIR).filter((d) => d === "fixtures" || d === "testco" || d.startsWith("mock-"));
const files = mockDirs.flatMap((d) => walk(join(TEST_DIR, d))).filter((f) => !f.endsWith("README.md"));

/** The problem with a file's label, or null. */
function problem(path: string, text: string): string | null {
  if (path.endsWith(".json")) {
    const source = (JSON.parse(text) as { source?: unknown }).source;
    return typeof source === "string" && LABELS.includes(source) ? null : 'needs "source": recorded | documented | invented';
  }
  const used = [...text.matchAll(/@data (\w+)/g)].map((m) => m[1]!);
  return used.length > 0 && used.every((l) => LABELS.includes(l)) ? null : "needs an @data recorded | documented | invented line";
}

describe("mock data is labelled", () => {
  it("finds the fixtures and the mocks", () => {
    expect(mockDirs).toEqual(expect.arrayContaining(["fixtures", "mock-anthropic", "mock-cj", "testco"]));
    expect(files.length).toBeGreaterThanOrEqual(10);
  });
  it.each(files.map((f) => [relative(TEST_DIR, f), f]))("%s", (_name, path) => {
    expect(problem(path, readFileSync(path, "utf8"))).toBeNull();
  });
  it("would fail an unlabelled or wrongly labelled file", () => {
    expect(problem("x.json", '{"body":{}}')).not.toBeNull();
    expect(problem("x.json", '{"source":"verified"}')).not.toBeNull();
    expect(problem("x.ts", "export const rows = [];")).not.toBeNull();
    expect(problem("x.ts", "// @data guessed: rows")).not.toBeNull();
  });
});
