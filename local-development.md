# Start Next.js and Inngest locally

Open two PowerShell terminals at the repository root. Keep both running while using the application and its background jobs.

> Local servers use the database and ARCA settings already configured in `.env`. Running locally does not automatically mean homologation or an isolated database. Inngest registers OCR, emission and scheduled recovery/cleanup jobs; use a test configuration for experiments. Never set `INNGEST_DEV` in a production deployment.

## Terminal 1 — application

```powershell
$env:INNGEST_DEV = "1"
pnpm dev
```

Open **http://localhost:3000**.

`INNGEST_DEV` is set only for this terminal and its child processes; this command does not edit `.env`. It directs the Inngest SDK to the local development server.

## Terminal 2 — Inngest development server

```powershell
npx inngest-cli@latest dev -u http://localhost:3000/api/inngest
```

If `npx` asks to download the CLI, review and accept the installation prompt to continue. The first launch requires internet access.

Open **http://localhost:8288**. Check that the application endpoint **http://localhost:3000/api/inngest** is registered and its functions are visible. Use the Inngest dashboard to inspect event and job execution status; do not manually trigger fiscal jobs merely to test connectivity.

## Stop the servers

Press **Ctrl+C** in each terminal. Stopping the local Inngest server does not undo work already performed by a job.

To remove the temporary development setting from Terminal 1 before reusing it:

```powershell
Remove-Item Env:INNGEST_DEV -ErrorAction SilentlyContinue
```

## If something does not connect

- If Next.js starts on a port other than `3000`, replace `3000` in the application URL and Inngest `-u` argument with the port printed by Next.js.
- If Inngest cannot discover the app, check that Next.js is running and inspect both terminals for errors.
- If jobs are not arriving locally, confirm that `INNGEST_DEV=1` was set in the terminal running Next.js, then restart Next.js after setting it.
- These instructions assume dependencies and the existing `.env` are already configured. They do not run seeds, migrations or reset any data.
