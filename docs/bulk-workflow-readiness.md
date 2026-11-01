# Bulk ticket workflow: local implementation and verification

The review, batch, pagination, duplicate-detection and OCR-recovery changes are implemented on local chained branches for local use with test data. They have not been merged, published, deployed or migrated into the user's test installation. Production infrastructure is not a prerequisite for local testing; passing isolated checks is not production approval.

## Implemented slices

| Slice | Commit | Outcome |
| --- | --- | --- |
| Review | `0672d15` | Actionable queues, historical access and original-ticket navigation |
| Batches | `6107b80` | Reusable company-owned batches, complete counts and terminal closure |
| Pagination | `1eacac7` | Bounded server reads, URL filters, stable navigation and explicit invoice preparation |
| Recovery | `5aa6878` | Company-scoped duplicate claims, possible-duplicate warnings and durable OCR recovery |

The final verification slice also extracts the unchanged UUID validator into a browser-safe utility. The first production build exposed a client import of the server upload guard and `node:crypto`; the corrected build passed. UUID compatibility was compared against the preceding implementation on 274 inputs.

## Observed proof and limits

- Unit/integration tests use isolated PGlite and controlled adapters. They cover company ownership, 200 tickets across twenty uploads, complete counters, rollback, exact invoice identity, fiscal-state preservation and OCR attempt fencing.
- Independent checks executed the security/concurrency regressions, including approval-snapshot-only retry denial, stale acknowledgements and migration metadata parity. They do not establish real multi-connection PostgreSQL contention.
- The visual runner checks responsive layouts and actions using synthetic data, mocked authentication/database boundaries and blocked external requests. It does not establish deployed authentication or live OCR/ARCA behavior.
- Migration `0013` preserves existing batch identities and relationships. Migration `0014` preserves stored lifecycle/fiscal data and adds fingerprint claims and dispatch intents. Their snapshots and isolated migrated schema were checked. Neither migration was applied to a real installation.
- Historical homologation evidence in `homologacion-own-cuit-result.md` is a prior single-invoice result, not an end-to-end test of this new workflow.

The final local browser run passed all 27 responsive layout checks and the upload, batch, duplicate-warning, OCR-retry, pagination, history, draft and fiscal-lock interactions. It observed no live fiscal writes. The subsequent suite passed 1,286 tests with two skipped tests (146 test files passed, one skipped). Four explicit Node tests also passed. Typecheck then found two optional-regex-capture typing errors in the new runner test; those were corrected with an explicit assertion. The final continuation passed all four Node regressions, nonincremental typecheck, lint and the production build. Lint retains 57 existing warnings, with no errors. No local check remains failed or pending; the two skipped suite tests remain skipped, not counted as passes.

Earlier browser failures are retained as diagnostic history, not hidden: invalid synthetic UUIDs initially broke navigation, and an importer-relative action missed the fixture mock, executing the real server action and importing Node crypto into Vite's browser context. Both fixture causes were corrected without weakening application UUID or fiscal validation. Actual RED/GREEN regressions cover valid identities, rejected invalid queries, exact ticket-to-invoice mapping and relative/alias/absolute mock resolution. The original client query import problem was corrected separately using the unchanged browser-safe UUID helper.

Run the extra fixture regressions explicitly with `node --import tsx --test scripts/verify-visual.test.ts`; Vitest currently discovers only `src/**/*.test.ts`. Full evidence, including earlier failures and pending checks, is recorded in `../odd/tasks/bulk-ticket-workflow.md`.

## Deployment decisions required

| Area | Required decision or proof |
| --- | --- |
| Receipt storage | Select a private durable implementation for the target deployment. `LocalReceiptStorage` explicitly rejects `NODE_ENV=production`; a passing build does not make production uploads usable. |
| Migrations and historical duplicates | Choose a maintenance window and restore-tested backup. Apply `0013`/`0014` through the installation's migration process; run `backfillUploadFingerprints(db, storage)` on actual private images while uploads are paused and resolve unreadable IDs. SQL alone cannot fingerprint old files. |
| Scheduler | Verify real signed Inngest delivery, periodic recovery and visibility of failures in a dedicated nonproduction installation. Do not disable signature verification to perform the check. |
| PostgreSQL | Authorize a disposable PostgreSQL target for independent-connection append/close, duplicate-upload and OCR-recovery contention checks with synthetic data and fiscal calls disabled. |
| Homologation | Select issuer, point of sale and dedicated test installation; explicitly authorize external OCR/ARCA calls and test issuance. Observe upload through CAE/PDF, mixed outcomes, interruption and recovery. |
| Backup and restore | Select the database/private-image backup mechanism and a separate restore target; prove restore without overwriting the source installation or exposing encryption dependencies. |
| Representative volume | Choose the expected workload and operating conditions. Existing 200-ticket isolated proof does not certify deployed throughput or OCR queue drain. |

No scope here authorizes pushing branches, creating PRs, merging, changing review mode, applying live migrations, writing fiscal records or replacing deployment infrastructure.

## Local testing and later deployment

For local testing, use a separate test database with migrations `0013` and `0014` applied through its normal migration procedure. Start the app with `pnpm dev`; asynchronous OCR also requires the local Inngest server and the configured extraction provider. No database migration or provider/ARCA call was performed as part of these isolated checks. Do not infer that the user's test database has the schema from a successful isolated test run.

Production storage selection and the operational exercises above are prerequisites for deployment or real-data readiness, not reasons to block local implementation testing. They require separate explicit authorization. Keep real data and credentials out of test evidence.
