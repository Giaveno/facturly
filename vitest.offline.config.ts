import "./src/test-support/offline-setup";
import { defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";
import { tmpdir } from "node:os";

export default defineConfig({
  envDir: false,
  cacheDir: tmpdir(),
  server: { host: "127.0.0.1" },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: ["**/*.integration.test.ts"],
    setupFiles: ["./src/test-support/offline-setup.ts"],
    pool: "forks",
    fileParallelism: false,
    watch: false,
    cache: false,
    hookTimeout: 10_000,
    testTimeout: 10_000,
  },
});
