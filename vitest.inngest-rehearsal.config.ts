import { defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";
import { tmpdir } from "node:os";

if (!process.env.FACTURLY_REHEARSAL_BINARY) {
  throw new Error("Set FACTURLY_REHEARSAL_BINARY to an installed Inngest executable");
}

export default defineConfig({
  envDir: false,
  cacheDir: tmpdir(),
  server: { host: "127.0.0.1" },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["src/test-support/inngest-rehearsal.integration.test.ts"],
    setupFiles: ["./src/test-support/inngest-loopback-setup.ts"],
    pool: "forks",
    fileParallelism: false,
    watch: false,
    cache: false,
    testTimeout: process.env.FACTURLY_REHEARSAL_DURABLE === "1" ? 480_000 : 320_000,
  },
});
