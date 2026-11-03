import { runCli } from "../src/lib/arca-diagnostic/cli";

console.log = console.info = console.warn = console.error = () => {};

async function main() {
  const result = await runCli(process.argv.slice(2), async input => {
    const { checkProductionConnectivity } = await import("../src/lib/arca-diagnostic/production-connectivity");
    const { createDiagnosticTransport } = await import("../src/lib/arca-diagnostic/transport");
    return checkProductionConnectivity(input, {
      databaseUrl: process.env.DATABASE_URL,
      readFile: async path => (await import("node:fs/promises")).readFile(path, "utf8"),
      getStore: async () => {
        const { getDb } = await import("../src/lib/db/client");
        const { DrizzleTaCacheStore } = await import("../src/lib/db/ta-cache-store");
        return new DrizzleTaCacheStore(getDb());
      },
      transport: createDiagnosticTransport(),
    });
  });
  await Promise.all([
    new Promise<void>(resolve => process.stdout.write(result.stdout, () => resolve())),
    new Promise<void>(resolve => process.stderr.write(result.stderr, () => resolve())),
  ]);
  process.exit(result.exitCode);
}
main().catch(() => {
  process.stderr.write("Diagnostic failed.\n", () => process.exit(4));
});
