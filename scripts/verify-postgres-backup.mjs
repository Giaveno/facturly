// Standalone synthetic restore drill. Never inherit a destination, credentials or application URL.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";

mkdirSync("test-results", { recursive: true });
const dir = mkdtempSync(resolve("test-results", "restore-drill-"));
const data = join(dir, "data");
const key = () => randomBytes(32).toString("hex");
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir,
  EMISSIONS_ENABLED: "false", FACTURLY_BACKUP_KEY: key(), PGHOST: "127.0.0.1", PGPORT: String(randomInt(49152, 65000)),
  PGDATABASE: "fixture", PGUSER: "drill_" + key().slice(0, 12), PGPASSWORD: key(), PGCLIENTENCODING: "UTF8" };
function run(program, args, input, overrides = {}, expectFailure = false) {
  // On Windows the postmaster can inherit pipes from pg_ctl and keep them open.
  const stdio = program === "pg_ctl" ? "ignore" : "pipe";
  const result = spawnSync(program, args, { env: { ...env, ...overrides }, input, stdio, windowsHide: true, timeout: 120000, encoding: "utf8" });
  if (result.error) throw result.error;
  assert.equal(result.status, expectFailure ? 1 : 0, result.stderr);
  return result.stdout?.trim() ?? "";
}
const sql = (database, input) => run("psql", ["-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1", "-d", database], input);
const cli = (mode, path, overrides, fail) => run(process.execPath, ["scripts/postgres-backup.mjs", mode, path], undefined, overrides, fail);
const bootstrap = join(dir, "init.secret");
writeFileSync(bootstrap, env.PGPASSWORD + "\n", { mode: 0o600, flag: "wx" });
try {
  run("initdb", ["-D", data, "-U", env.PGUSER, "--pwfile=" + bootstrap, "-A", "scram-sha-256", "--no-locale", "-E", "UTF8"]);
} finally {
  unlinkSync(bootstrap);
}
run("pg_ctl", ["-D", data, "-l", join(dir, "server.log"), "-o", `-h 127.0.0.1 -p ${env.PGPORT}`, "-w", "start"]);
try {
  assert.equal(sql("postgres", "SELECT current_user"), env.PGUSER);
  run("createdb", ["-w", "fixture"]);
  const { entries } = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
  for (const { tag } of entries) sql("fixture", readFileSync(`drizzle/${tag}.sql`, "utf8"));
  sql("fixture", `
    INSERT INTO clients(cuit,razon_social,pto_vta,condicion_iva) VALUES ('20329642330','Prueba sintética',2,'monotributista');
    INSERT INTO delegations(client_id,cuit,enabled) SELECT id,cuit,true FROM clients;
    INSERT INTO batches(client_id) SELECT id FROM clients;
    INSERT INTO photos(batch_id,storage_key) SELECT id,'fixture.png' FROM batches;
    INSERT INTO ocr_rows(photo_id,fields,confidence) SELECT id,'{}','{}' FROM photos;
    INSERT INTO invoices(ocr_row_id,client_id,status) SELECT r.id,c.id,'EMIT_FAILED' FROM ocr_rows r CROSS JOIN clients c;
    INSERT INTO emission_requests(id,scope,invoice_ids,confirmed_environment,failed_at)
      SELECT gen_random_uuid(),'fixture',jsonb_build_array(id),'homologacion',now() FROM invoices;
    INSERT INTO emission_request_items(invoice_id,request_id,state,result)
      SELECT i.id,r.id,'completed','{"outcome":"failed_transient"}' FROM invoices i CROSS JOIN emission_requests r;
    INSERT INTO audit_log(actor,action,payload) SELECT 'fixture','review',jsonb_build_object('n',n) FROM generate_series(1,500) n;
    INSERT INTO emission_series_claims(series_key,lease_expires_at_ms,uncertain,uncertain_since_ms) VALUES ('test',100,true,100);
    INSERT INTO comprobantes(empresa_id,ambiente,emisor_cuit,emisor_condicion_iva,cbte_tipo,pto_vta,cbte_nro,
      doc_tipo,doc_nro,condicion_iva_receptor,fecha,importe_neto_centavos,importe_iva_centavos,importe_exento_centavos,
      importe_tributos_centavos,importe_total_centavos,estado,idempotency_key,cae,cae_vto)
    SELECT id,'homologacion',cuit,'monotributista',11,2,n,99,'0',5,'2026-01-01',100,0,0,0,100,
      (CASE WHEN n=1 THEN 'aprobado' ELSE 'incierto' END)::comprobante_estado,'fixture-'||n,
      CASE WHEN n=1 THEN '12345678901234' END, CASE WHEN n=1 THEN '2026-01-11'::date END
    FROM clients CROSS JOIN generate_series(1,2) n;`);
  const snapshot = db => sql(db, `
    SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1;
    SELECT indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1;
    SELECT conname,pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY 1,2;
    SELECT format('SELECT to_jsonb(t) FROM %I t ORDER BY 1;',tablename)
      FROM pg_tables WHERE schemaname='public' ORDER BY tablename
    \\gexec
  `);
  const before = snapshot("fixture");
  const archive = cli("backup", dir);
  if (process.platform === "win32") {
    const passfile = join(dir, "fixture.pgpass");
    writeFileSync(passfile, `127.0.0.1:${env.PGPORT}:fixture:${env.PGUSER}:${env.PGPASSWORD}\n`, { flag: "wx" });
    try {
      const shell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const args = ["-NoProfile", "-NonInteractive"];
      const profile = { LOCALAPPDATA: dir, PGPASSFILE: passfile, PGPASSWORD: "", SystemDrive: process.env.SystemDrive,
        USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, PATHEXT: process.env.PATHEXT, ComSpec: process.env.ComSpec,
        NODE_DRILL: process.execPath };
      run(shell, [...args, "-Command", `
        $ErrorActionPreference = "Stop"
        $folder = New-Item -ItemType Directory -Path (Join-Path $env:LOCALAPPDATA "Facturly")
        @{ Hostname=$env:PGHOST; Port=$env:PGPORT; Username=$env:PGUSER; Database=$env:PGDATABASE
           Passfile=$env:PGPASSFILE; Destination=$env:LOCALAPPDATA; Node=$env:NODE_DRILL
           Bin=(Split-Path (Get-Command pg_dump.exe).Source)
           Key=(ConvertTo-SecureString -String $env:FACTURLY_BACKUP_KEY -AsPlainText -Force)
        } | Export-Clixml -LiteralPath (Join-Path $folder.FullName "daily-backup.xml")
      `], undefined, profile);
      const scheduled = run(shell, [...args, "-File", "scripts/daily-postgres-backup.ps1", "-Mode", "Run"],
        undefined, { ...profile, FACTURLY_BACKUP_KEY: "" });
      assert.notEqual(scheduled, archive);
      assert.equal(snapshot(cli("restore", scheduled)), before);
      console.log("Windows daily backup and restore verified with a temporary profile");
    } finally {
      unlinkSync(passfile);
    }
  }
  const bytes = readFileSync(archive);
  assert(!bytes.includes("20329642330"));
  bytes[bytes.length - 1] ^= 1;
  const altered = join(dir, "tampered.fpg");
  writeFileSync(altered, bytes);
  cli("restore", altered, {}, true);
  cli("restore", archive, { FACTURLY_BACKUP_KEY: key() }, true);
  cli("restore", archive, { EMISSIONS_ENABLED: "" }, true);
  cli("restore", archive, { PGHOST: "localhost" }, true);
  assert.equal(sql("postgres", "SELECT count(*) FROM pg_database WHERE datname LIKE 'facturly_restore_%'"), process.platform === "win32" ? "1" : "0");
  const restored = cli("restore", archive);
  assert.match(restored, /^facturly_restore_[a-f0-9]{24}$/);
  assert.equal(snapshot(restored), before);
  assert.equal(snapshot("fixture"), before);
  console.log({ migrations: entries.length, tables: sql(restored, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    restored: true, sourceUnchanged: true, rejectedInvalidRestores: 4 });
} finally {
  run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
}
