# Bulk ticket workflow: verified locally, deployment proof pending

The review, batch, pagination, duplicate-detection and OCR-recovery changes are implemented on local chained branches. They have not been merged, published, deployed or migrated into a real database. Passing isolated checks is not production approval.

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

Final combined checks observed 1,286 passing tests and two skipped tests, followed by successful nonincremental typecheck and lint (57 existing warnings). The corrected production build passed separately. The final synthetic browser run failed with a 30-second locator timeout waiting for the exact `Revisados` button at `scripts/verify-visual.mjs:253`; it must not be reported as a pass. No automatic restart followed that timeout. Earlier slice-level browser passes are historical evidence only, not final-candidate browser approval. Full evidence and pending work are recorded in `../odd/tasks/bulk-ticket-workflow.md`.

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

## Next action

Choose the intended operating environment and receipt-storage implementation first. Then authorize the specific nonproduction deployment/migration and operational exercises. Keep real data and credentials out of test evidence.
