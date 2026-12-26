/**
 * The configuration of the opt-in live case (#133 A3-12), kept apart from the repository's
 * own vitest configuration on purpose: it includes only `live-case.live.ts`, which the
 * default projects never match, and it does NOT load `src/test/no-model-egress.ts`, the
 * guard that stops a test from reaching the provider. Nothing in CI or any workflow runs it.
 */
import path from "node:path";
import { defineConfig } from "vitest/config";

const root = path.resolve(__dirname, "../..");

export default defineConfig({
  root,
  test: {
    include: ["scripts/assistant-live/*.live.ts"],
    environment: "node",
    testTimeout: 180_000,
  },
  resolve: {
    alias: {
      "@": path.resolve(root, "src"),
      "server-only": path.resolve(root, "src/test/server-only-stub.ts"),
    },
  },
});
