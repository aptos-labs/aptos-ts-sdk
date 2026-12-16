import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import unitConfig from "./vitest.config.unit";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Runs the full unit suite on the pure-JS `@noble/*` crypto providers (as used in
 * browsers and React Native) instead of native `node:crypto`, so both
 * implementations get identical test coverage. See tests/forceNobleCrypto.ts.
 */
export default mergeConfig(
  unitConfig,
  defineConfig({
    test: {
      // Setup files run before each test file's imports, so the SDK never sees node:crypto.
      setupFiles: [path.resolve(__dirname, "tests/forceNobleCrypto.ts")],
      env: { APTOS_SDK_TEST_CRYPTO: "noble" },
    },
  }),
);
