# Review and commit remaining local changes
Objective: review and commit the remaining Facturly changes locally, grouped by functionality; no push, release, fiscal calls or live-data changes. Branch: feat/bulk-ticket-workflow-05-verification.
Checks: offline Vitest, focused script tests, TypeScript, lint and scoped independent/native review as applicable. Delivery: local feature-branch-chain units, preserving the previously selected strategy; forecast 1200–2000 authored lines excluding generated lockfile.

## Specs
S1. User: "bien, excelente, entonces ahora deberiamos hacer una revision y hacer commit de todo estos cambios que tenemos sin subir, podrias encargarte de eso?"
S2. User selected: "Mantener las skills locales — recomendado"; consequence accepted: "Conservar `.agents/` y `skills-lock.json` en tu PC, excluirlos con `.gitignore` y revisar/commitear solo aplicación, diagnóstico, pruebas y documentación."

## Tasks
T1 | S1,S2 | inline bookkeeping/safety, independent scope review | in_progress | Protect private/local material and establish exact commit scopes without deleting files. Metadata-only structural checks and independent source review passed. Added matching ESLint skill exclusion after observed RED (15 vendor-only errors); GREEN lint exit0, 57 baseline warnings. Commit pending.
T2 | S1 | delegated read-only review, parent selective commit | pending | Review diagnostic CLI, public-output/transport/cache boundaries, tests/docs and package script; correct stale documentation only, report any behavior defect before expanding scope. Commit pending.
T3 | S1 | delegated read-only review, parent selective commit | pending | Review shared selects, UI adoption/upload and dependencies; verify meaningful interactions proportionately without connecting to live app data. Commit pending.
T4 | S1 | delegated read-only review, parent selective commit | pending | Review visual verification tooling and its script tests; distinguish fixtures from live mutation paths. Commit pending.
T5 | S1,S2 | parent seam checks and native review continuations | pending | Run applicable offline checks, report all failures/skips, confirm intended files committed and private/skills/artifacts excluded; no push. Commit pending.

## Log
L1. Original user request verbatim: "bien, excelente, entonces ahora deberiamos hacer una revision y hacer commit de todo estos cambios que tenemos sin subir, podrias encargarte de eso?"
L2. User explicitly chose to keep .agents/ and skills-lock.json local. Metadata inventory:198 skill files/4.6MB; lock lists17 roots versus24 installed. These are not application commit scope. Root next and facturas-arca@0.1.0 are zero-byte artifacts; preserve, exclude, do not delete. facturly-arca/ contains public .csr not currently ignored although key/cert extensions are; exclude entire directory without reading credentials.
L3. Baseline HEAD95359cd, stage empty. Existing pilot implementation already committed. Remaining units: diagnostic src/lib/arca-diagnostic + entrypoint/docs/cache-boundary test and package-script hunk; shared select and UI/upload/dependency changes; visual scripts. All application state/credentials/fiscal operations are out of scope. Do not read .env/private material, start app/worker, emit/anul/reconcile invoices or call ARCA. Runtime invoice verification completed in prior task and is not repeated.
L4. Initial read-only map identified stale production-connectivity docs claiming literalNULL unavailable despite current parser/tests accepting it. Review before commit; no new behavior changes authorized by findings alone. SSR select/upload tests do not establish browser interactions. Native review requested by user; inspect authority before native START and use exact provider routes, never include private/local untracked paths.
