# facturas-arca

Automates ARCA (ex-AFIP) invoicing for a single accountant: receipt photos in →
OCR → review → comprobante (Factura A/B/C) → `FECAESolicitar` → CAE → PDF + Excel.

A hexagonal TypeScript monolith (Next.js 15 + React 19 + Drizzle + Neon Postgres +
Inngest), fully testable offline (Vitest + PGlite + fake adapters). The whole
flow runs end-to-end with **no credentials and no network** via `pnpm demo`.

## Commands

| Command                 | What it does                                              |
| ----------------------- | --------------------------------------------------------- |
| `pnpm dev`              | Start the Next.js dev server                              |
| `pnpm build`            | Production build (also type-checks)                       |
| `pnpm test`             | Run the offline unit/integration suite (Vitest + PGlite)  |
| `pnpm test:watch`       | Same, watch mode                                          |
| `pnpm test:e2e`         | Playwright end-to-end suite                               |
| `pnpm demo`             | Offline demo of the full flow (`pnpm demo --debug` for raw QR) |
| `pnpm typecheck`        | `tsc --noEmit`                                            |
| `pnpm lint`             | ESLint                                                    |
| `pnpm db:generate`      | Emit a new Drizzle migration from the schema              |
| `pnpm db:migrate`       | Apply pending migrations to `DATABASE_URL`                |
| `pnpm db:push`          | Push the schema directly (dev only)                       |
| `pnpm db:seed`          | Create/update the single accountant from env vars         |
| `pnpm homologacion:spike` | Manual pre-apply gate vs ARCA homologación (needs creds) |

## Demo mode (offline) — env vars

`pnpm demo` boots the offline stack by selecting drivers via env vars. **Every
non-default value below is TEST/DEMO ONLY and is refused at startup when
`NODE_ENV=production`** — it is structurally impossible to run the fake stack or
test auth in a production build. Defaults are always the safe production values.

| Variable          | Safe default | Demo/test value | Meaning                              |
| ----------------- | ------------ | --------------- | ------------------------------------ |
| `DATABASE_DRIVER` | `pg`         | `pglite`        | Neon Postgres vs in-process Postgres |
| `ARCA_ADAPTER`    | `prod`       | `fake`          | Real WSAA/WSFEv1 vs in-memory fake   |
| `OCR_ADAPTER`     | `prod`       | `fake`          | (not wired yet) vs in-memory fake    |
| `AUTH_MODE`       | `real`       | `test`          | Fail-closed deny-all vs stub session |

## Authentication (single accountant)

Login uses NextAuth v5 (credentials provider) against the `accountant` table.

1. Set `AUTH_SECRET` (required in production — no fallback): `openssl rand -base64 32`.
2. Seed the accountant:
   ```bash
   ACCOUNTANT_EMAIL=contador@example.com \
   ACCOUNTANT_PASSWORD='a-strong-password' \
   pnpm db:seed
   ```
3. `pnpm dev`, then open `/login` and sign in. The password is bcrypt-hashed
   (never stored or logged in plaintext).

The app shell (Upload / Review / Invoices / Clients) and the app API routes are
protected by `src/middleware.ts`; unauthenticated page requests redirect to
`/login`, unauthenticated API requests get a 401. NextAuth's own routes
(`/api/auth`) and the Inngest endpoint (`/api/inngest`) are exempt.

## Workspace interface

- Batches: **Lotes** lists the issuing company, creation date, ticket count and progress across all six review states. Open **Revisar lote** to restrict review to that batch; rejected and emitted originals remain consultable. Rename batches at any time. **Cerrar lote** is available only when every ticket is emitted or rejected (or the batch is empty); closing retains all records and images and prevents further uploads. Extraction/issuance errors and uncertain fiscal results block closing until resolved. Batch actions never approve or emit invoices.
- Upload: choose **Crear un lote** with an editable automatic name, or **Agregar archivos a uno abierto** for the selected company. Batch names accept 1–100 characters after trimming, without control/formatting characters or `<` / `>`. Each batch belongs to exactly one company; append and close serialize on the same database row lock. Multiple requests can add 200 or more tickets to one batch without increasing the per-request limits. Successful uploads offer **Revisar este lote** and retain the new batch for the next request. Legacy callers omitting both `batchId` and `batchName` still create a new batch per upload. `POST /api/upload` accepts optional `batchName` for creation or `batchId` for append, never both. `GET /api/batches` lists batches; authenticated, same-origin `POST /api/batches` accepts `{ id, action: "rename", name }` or `{ id, action: "close" }`. Invalid input returns 400, missing batches 404, and company mismatch, closed append or unfinished closure 409 without committed ticket/counter changes.
- Upload: choose the issuing company, drag images into the upload area or use **Elegir archivos**, then review the selected filenames before uploading. Remove individual files or clear the selection before submitting. The server enforces JPG/PNG/WebP, 10 images, 10 MiB per image and the total request limit.
- Review opens in **Por revisar**. **Revisados**, **Procesando** and **Con problemas** separate confirmed reviews, in-flight extraction/issuance and failures. **Rechazados** remains consultable outside pending work; **Historial** shows emitted originals read-only without deleting their data or images. Successful review confirmation, approval, rejection and deletion advance to the next visible ticket; saving corrections stays on the ticket and never confirms or approves it. Unsaved drafts survive ticket and filter changes.
- Review uses server-side pages of 25 tickets, ordered by extraction creation time and ticket ID. Search (literal, case-insensitive name/CUIT/ticket/company/batch), company, batch, state and inclusive receipt-date filters are combined with AND. Apply search with Enter or **Aplicar filtros y búsqueda**. Queue counters include every matching ticket across all pages and all states; the result total applies the selected state. Dates refer to the extracted receipt date, not the fiscal issuance date. URLs retain `q`, `company`, `batch`, `status`, `from`, `to`, `page` and `selected`; Back restores the page and selection, and corrections refresh that location. Tab-memory drafts survive page/filter changes without storing receipt data in browser storage. Invalid page/state/date values fall back to defaults; invalid UUIDs or reversed date ranges show **Filtros inválidos**, missing original links show **Comprobante no encontrado**, and obsolete pages clamp to the last nonempty page. Explicit `ticket` links locate the exact original in its actual queue/page, independently of other filters. Browsing never creates invoices; an authenticated explicit review/reject action prepares only its own missing invoice through the existing locked workflow. Batch totals and closure checks aggregate the complete dataset in SQL without invoice materialization. The legacy internal full-list helpers and unpaginated invoice API contract remain available.
- Invoices retain a readable link to each originating batch for both modern and legacy review-linked invoices. Manually created comprobantes have no invented batch relationship.
- Invoices: **Ver ticket original** opens the original image and extracted data through `/review?ticket=<row-id>` for linked modern comprobantes and legacy invoices. Manually created comprobantes without a review relationship have no ticket link. Uncertain fiscal outcomes stay locked and require reconciliation in **Facturas** before another issuance; navigation never retries emission.
- Clients: open **Registrar nueva empresa** to add an issuer. Each company card exposes its existing editing, delegation and point-of-sale controls under **Administrar empresa**.
- On mobile, open the navigation menu from the top bar; Escape or the close button dismisses it. The top bar displays the configured fiscal environment, not a simulated status.
- Visual changes do not combine review confirmation with fiscal approval. No invoice is emitted by selecting files, opening cards or navigating.

For isolated UI verification, run `node scripts/verify-visual.mjs` after installing Playwright's Chromium browser. The script serves the production page components on `127.0.0.1:4179` with synthetic data, replaces authentication/database dependencies in the preview bundle only, intercepts API requests and blocks external network traffic. It checks desktop/tablet/mobile layouts and upload/review interactions, then closes its server. Screenshots go to `.data/visual-review/`. This is not a live authentication, database or fiscal integration test.

## Duplicate files and OCR recovery

- Identical uploaded bytes are rejected with HTTP 409 within one company, including repeated files in one request, later batches and concurrent requests. The request rolls back as a unit; newly owned files are compensated, never an existing destination file. SHA-256 claims have a database unique index on company + hash. Claims are retained even after explicit ticket deletion so historical uploads cannot silently return as new sales. Different companies may upload the same bytes. Only image content recognized by the existing upload guard is fingerprinted; the public upload route still rejects unsupported content. The synchronous offline fixture pipeline and asynchronous marker-byte demo protocol remain unchanged and do not treat synthetic OCR scenario bytes as actual uploaded files.
- **Posible ticket repetido** is a separate, nonblocking warning in Review. It compares positive amount and nonempty ticket date within the company, checking name/CUIT when available. It never infers a sale from amount alone, and never rejects, merges, deletes, approves or emits. Coincident date/amount may be legitimate; inspect the originals before deciding.
- **Reintentar extracción** uses the saved image after an OCR failure. **Recuperar procesamiento** schedules saved, undispatched tickets in **Procesando**. Both use authenticated, same-origin `POST /api/rows/<row-id>/retry`; invalid IDs return 400, absent rows 404 and ineligible/fiscally active tickets 409. Successful scheduling returns `{ rowId, status: "PENDING" }`. It does not create another ticket or invoice. Concurrent/repeated scheduling shares one durable attempt/event ID; workers claim the attempt under the existing row lock and discard stale completions.
- Each asynchronous upload commits its OCR dispatch intent with its row. Dispatch acknowledgement is recorded only after Inngest accepts it. A lost acknowledgement reuses the same event ID. The five-minute OCR recovery job retries at most 100 pending intents per run; OCR claims interrupted for over 15 minutes receive a new attempt. This timeout may repeat an external extraction, but cannot commit an obsolete result or trigger fiscal issuance. Inngest scheduling must actually be running for automatic recovery.
- A partially scheduled upload returns HTTP 503 with `saved: true`, its `batchId` and saved `rows`, not a rolled-back upload. The upload interface clears the saved selection and links to that batch's processing queue; do not reupload. A retry whose scheduling cannot be confirmed returns 503 but retains its intent for later recovery. The existing cleanup outbox retries failed compensation of newly owned files. Abrupt process death before compensation remains an operational filesystem reconciliation risk; no multi-resource atomicity is claimed.
- **Resultado fiscal incierto** is not **Emisión rechazada**. Continue using explicit verification in **Facturas** before any further emission. OCR recovery cannot reset approvals, fiscal reservations or comprobantes, and never calls ARCA or implicitly reissues.

### Additive migration and historical hash backfill

`0014_upload_recovery.sql` adds fingerprint claims and an OCR dispatch outbox. It backfills dispatch intents only for existing PENDING rows, without changing ticket, invoice, audit or fiscal state. SQL deliberately does not invent file hashes from names, extracted data or fixture snapshots. Before enabling uploads in an existing installation, pause uploads and run the application service `backfillUploadFingerprints(db, storage)` against the actual private storage after the normal backup/migration procedure. It hashes readable validated storage objects, tolerates repeated historical photos by upserting one company/hash claim, and reports unreadable photo IDs. Resolve those reports before claiming historical duplicate coverage; no history is deleted or reassigned. Repeating the service is safe. This implementation applies migrations only to isolated test databases, not a real installation. Snapshot `0014_snapshot.json` continues the `0013` lineage and records both additive tables without changing prior metadata. The isolated regression checks its journal position and compares column types, nullability, defaults, primary keys, foreign-key relationships/delete actions and unique-index structure against the Drizzle schema and migrated PGlite database. No schema generator or live migration was run.

## Batch migration safety

`0013_operational_batches.sql` only adds a name and nullable closure timestamp. It backfills existing names from the original creation date and ID prefix without changing ownership, IDs, photos, OCR rows or fiscal records. Existing batches remain open. Migration tests run against isolated PGlite databases; no live migration is part of this implementation. Follow the deployment's backup and migration process before enabling this schema in a real environment. Batch listing now uses grouped SQL status counts; opening the batch/upload interfaces does not hydrate every historical ticket or create invoices.

## Inngest (background jobs)

The emission, OCR, and lost-CAE recovery jobs are served at `/api/inngest`.
That endpoint verifies Inngest webhook signatures, so it needs
`INNGEST_SIGNING_KEY` (from the Inngest dashboard) in the environment.

- **`INNGEST_SIGNING_KEY` is REQUIRED in production** — the app refuses to start
  without it.
- **`INNGEST_DEV` must NEVER be set in production.** It switches Inngest into dev
  mode and disables signature verification entirely, which would let the emission
  (real invoices) and OCR endpoints execute unverified webhooks. It is refused at
  startup when `NODE_ENV=production`.
