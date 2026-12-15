// Dedicated CLI. No dotenv, application imports, workers or connection URL on the command line.
import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { linkSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const header = Buffer.from("FACTURLY-PG-1");
const limit = 256 * 1024 * 1024;
const env = process.env;
const [mode, path, ...extra] = process.argv.slice(2);
function check(condition, message) {
  if (!condition) throw new Error(message);
}

function pg(tool, args, input) {
  const child = {};
  for (const name of ["PATH", "SystemRoot", "TEMP", "TMP", "PGHOST", "PGPORT", "PGUSER",
    "PGPASSWORD", "PGPASSFILE", "PGSSLROOTCERT", "PGSSLMODE"]) {
    if (env[name]) child[name] = env[name];
  }
  child.PGCONNECT_TIMEOUT = "10";
  child.PGCLIENTENCODING = "UTF8";
  if (tool === "pg_dump") child.PGOPTIONS = "-c default_transaction_read_only=on";
  const run = spawnSync(tool, args, { input, env: child, windowsHide: true, maxBuffer: limit, timeout: 600000 });
  check(!run.error && run.status === 0, `${tool} falló (${run.error?.code ?? run.status}).`);
  return run.stdout;
}

function backup(key) {
  check(/^[a-zA-Z0-9_-]+$/.test(env.PGDATABASE ?? ""), "Indicá PGDATABASE sin parámetros de conexión.");
  check(statSync(path).isDirectory(), "Falta la carpeta de destino.");
  const dump = pg("pg_dump", ["-w", "-Fc", "--lock-wait-timeout=10s", "-d", env.PGDATABASE]);
  check(dump.length <= limit && dump.subarray(0, 5).toString() === "PGDMP", "Archivo PostgreSQL inválido.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(dump), cipher.final()]);
  const filename = join(path, `facturly-${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}.fpg`);
  const partial = filename + ".partial";
  writeFileSync(partial, Buffer.concat([header, iv, cipher.getAuthTag(), body]), { mode: 0o600, flag: "wx", flush: true });
  // Publish only a complete archive, without replacing a previous backup.
  linkSync(partial, filename);
  unlinkSync(partial);
  console.log(filename);
}

function restore(key) {
  check(env.PGHOST === "127.0.0.1", "La restauración solo admite PostgreSQL local.");
  check(statSync(path).size <= limit + header.length + 28, "El respaldo excede el límite.");
  const data = readFileSync(path);
  check(data.subarray(0, header.length).equals(header), "Formato de respaldo desconocido.");
  const payload = data.subarray(header.length);
  const decipher = createDecipheriv("aes-256-gcm", key, payload.subarray(0, 12));
  decipher.setAAD(header);
  decipher.setAuthTag(payload.subarray(12, 28));
  // Authenticate the entire file before executing even the first SQL statement.
  const dump = Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]);
  check(dump.subarray(0, 5).toString() === "PGDMP", "Archivo PostgreSQL inválido.");
  const database = "facturly_restore_" + randomBytes(12).toString("hex");
  pg("createdb", ["-w", "--maintenance-db=postgres", "-T", "template0", database]);
  console.log(database);
  pg("pg_restore", ["-w", "--exit-on-error", "--single-transaction", "--no-owner", "--no-privileges", "-d", database], dump);
}

try {
  check(env.EMISSIONS_ENABLED === "false", "Se requiere EMISSIONS_ENABLED=false.");
  check(path && !extra.length && ["backup", "restore"].includes(mode), "Uso: postgres-backup.mjs backup CARPETA | restore ARCHIVO");
  check(env.PGHOST && env.PGUSER && /^\d{1,5}$/.test(env.PGPORT ?? ""), "Indicá PGHOST, PGPORT y PGUSER.");
  check(env.PGHOST === "127.0.0.1" || env.PGSSLMODE === "verify-full", "Para conexiones remotas se requiere PGSSLMODE=verify-full.");
  check(/^[a-fA-F0-9]{64}$/.test(env.FACTURLY_BACKUP_KEY ?? ""), "Se requiere una clave independiente de 32 bytes en hexadecimal.");
  const key = Buffer.from(env.FACTURLY_BACKUP_KEY, "hex");
  if (mode === "backup") backup(key);
  else restore(key);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
