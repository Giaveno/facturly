export {};

// Retain the old CLI entry point so existing commands fail safely.
async function main() {
  throw new Error("Diagnostic issuance retired; use the normal application emission service");
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
