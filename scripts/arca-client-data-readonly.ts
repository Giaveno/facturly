import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../src/lib/db/schema";
import { DrizzleCredentialsRepository } from "../src/lib/db/credentials-repository";
import { DrizzleTaCacheStore } from "../src/lib/db/ta-cache-store";
import { loadClientData, runClientDataCli, runClientDataProbe } from "../src/lib/arca-diagnostic/client-data-probe";

async function main(): Promise<void> {
  process.exitCode = await runClientDataCli(async () => {
    if (process.argv.length !== 2) throw new Error("denied");
    process.loadEnvFile(".env");
    const databaseUrl = process.env.DATABASE_URL, aesKey = process.env.AES_KEY;
    if (!databaseUrl || !aesKey) throw new Error("denied");
    return runClientDataProbe(async () => {
      const pool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 5000, query_timeout: 5000, statement_timeout: 5000 });
      try {
        const connection = await pool.connect();
        const db = drizzle(connection, { schema });
        return await loadClientData({ query: (sql, values) => connection.query(sql, values), close: async () => { connection.release(); } }, new DrizzleCredentialsRepository(db), new DrizzleTaCacheStore(db));
      } finally { await pool.end(); }
    }, aesKey);
  }, text => console.log(text), () => {});
}

void main();
