import { defineConfig } from "vitest/config";
// Integration tests share one local Postgres + mock CJ, so files run one after another.
export default defineConfig({ test: { include: ["test/integration/**/*.test.ts"], environment: "node", testTimeout: 90_000, hookTimeout: 60_000, fileParallelism: false } });
