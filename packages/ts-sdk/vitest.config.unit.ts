import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    setupFiles: [path.resolve(__dirname, "tests/setupDotenv.ts")],
    include: ["tests/unit/**/*.test.ts"],
    pool: "forks",
    maxWorkers: 4,
    testTimeout: 30000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text", ["lcov", { projectRoot: path.resolve(__dirname, "../..") }]],
      reportsDirectory: "./coverage",
      exclude: [
        "tests/**",
        // Keep this list in lockstep with vitest.config.ts.
        "src/internal/queries/**",
        "src/types/generated/**",
        "src/cli/**",
        "src/utils/normalizeBundle.ts",
        "src/transactions/management/asyncQueue.ts",
        // Event-loop worker covered by tests/e2e/transactionManagement/transactionWorker.test.ts.
        "src/transactions/management/transactionWorker.ts",
        // Thin EventEmitter wrapper over TransactionWorker; e2e-covered.
        "src/api/transactionSubmission/management.ts",
        // Complex keyless account surface covered by keyless unit + e2e tests.
        "src/account/AbstractKeylessAccount.ts",
        "src/index.ts",
        "src/version.ts",
      ],
    },
  },
  resolve: {
    alias: {
      "#crypto/core": path.resolve(__dirname, "src/core/crypto/backend/core.node.ts"),
      "#crypto/slh-dsa": path.resolve(__dirname, "src/core/crypto/backend/slhDsa.node.ts"),
    },
    extensions: [".ts", ".tsx", ".js", ".jsx", ".json"],
  },
});
