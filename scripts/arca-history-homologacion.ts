import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../src/lib/db/schema";
import { DrizzleCredentialsRepository } from "../src/lib/db/credentials-repository";
import { loadHistoryCredentials, runHistoryCli, runHistoryProbe } from "../src/lib/homologacion/history-probe";

async function main(): Promise<void> {
  process.exitCode = await runHistoryCli(async () => {
    if (process.argv.length !== 2) throw Error("arguments-denied");
    process.loadEnvFile(".env");
    const databaseUrl = process.env.DATABASE_URL;
    const aesKey = process.env.AES_KEY;
    if (!databaseUrl || !aesKey) throw Error("configuration-missing");
    return runHistoryProbe(async () => {
      const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000, query_timeout: 5000, statement_timeout: 5000, max: 1 });
      try {
        const connection = await pool.connect();
        const repository = new DrizzleCredentialsRepository(drizzle(connection, { schema }));
        return await loadHistoryCredentials({ query: sql => connection.query(sql), close: async () => { connection.release(); } }, () => repository.get());
      } finally { await pool.end(); }
    }, aesKey);
  }, text => console.log(text), text => console.error(text));
}

void main();
