import path from "node:path";
import { defineConfig } from "vitest/config";
import { assertTidbDevelopmentTarget } from "./server/integration/tidbTargetGuard";

assertTidbDevelopmentTarget();

export default defineConfig({
  root: path.resolve(import.meta.dirname),
  test: {
    environment: "node",
    include: ["server/integration/retailerPartnerConcurrency.integration.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});
