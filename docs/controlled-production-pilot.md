# Controlled production pilot: offline checks

T1 verifies point-of-sale parsing locally. It does not enable production issuance, prove live ARCA connectivity, or change the existing environment or Neon database.

## Run the focused checks

Use the installed local dependencies only:

```sh
pnpm exec vitest run --config vitest.offline.config.ts --configLoader runner src/adapters/arca/points-of-sale.test.ts src/test-support/offline-setup.test.ts
```

The dedicated config sets `envDir: false`, disables Vitest caching, excludes `*.integration.test.ts`, and installs the offline setup before tests. The runner config loader avoids writing a bundled config inside the repository. The same setup runs during config evaluation and in each test worker.

The setup removes inherited database configuration and application secret/configuration variables by name without printing their values. It rejects fetch, HTTP, HTTPS, TCP socket connections, TLS connections, UDP socket creation, and DNS lookups/resolution before dispatch. In-memory PGlite remains supported and has an explicit smoke test. These guards are test isolation, not an operating-system sandbox; do not run arbitrary subprocesses or live integration tests through this runner.

Do not use the default test runner for this task. Do not read environment files, credentials, certificates, `facturly-arca/`, or live databases. Do not install dependencies, activate configuration, or call ARCA.

## Parser compatibility

| Provider value | Normalization |
| --- | --- |
| Exact `CAE - Monotributo` | `CAE` |
| Exact `CAE` or `CAEA` | Unchanged |
| Literal `FchBaja` value `NULL` | No deregistration date |
| Missing or empty `FchBaja` | Existing no-deregistration behavior |
| Real valid deregistration date | Deregistered |
| Invalid date, unknown emission label, or unknown blocked flag | Never available |
| Blocked point | Never available |

Only the evidenced additional label is accepted; there is no prefix matching. The shared public WSFE parser remains the single normalization boundary. Its existing XML whitespace trimming is unchanged: padded `CAE` already normalized to `CAE` before this work. Literal `NULL` support, not a new whitespace rule, changes the diagnostic classification for padded `CAE` combined with `FchBaja=NULL`. Raw diagnostic field observations still preserve spaces and retain their existing redaction bounds. No live diagnostic command is executed.

## Evidence and remaining scope

The focused run observed seven expected parser failures before the fix (exit 1), then 33 passing tests after it (exit 0), including offline setup tests. The setup, including DNS hardening, was bootstrapped before exercising each network API because executing intentionally unguarded network checks would violate the offline boundary.

A temporary differential harness loaded the baseline WSFE source from `git show HEAD` and the changed source through the offline Vite configuration. Across 79 existing public-parser inputs, both processes exited 0 with identical stdout and stderr. No history-dependent tests were added to the repository.

TypeScript can be checked without updating the existing incremental artifact:

```sh
pnpm exec tsc --noEmit --incremental false
```

The parser evidence above covers T1 / S1 and S4 only. Passing offline tests does not authorize a credential read, provider query, or invoice issuance.

## T2: controlled production core

Production issuance requires all of the following configuration and server-side evidence:

| Name | Contract |
| --- | --- |
| `ARCA_ENV` | Exactly `homologacion` or `production`. Absent application configuration retains the homologation default for composition/read-only operations. Issuance still requires an explicit environment. Empty, misspelled, whitespace-padded and differently cased values reject; nothing defaults to production. |
| `EMISSIONS_ENABLED` | Defaults to false. Only case-insensitive, whitespace-trimmed `true` enables issuance. This switch is not required for gateway consultation or canonical recovery. |
| `ARCA_PRODUCTION_PILOT_INVOICE_ID` | One exact nonsecret internal invoice ID, without surrounding whitespace. No default selection. It must identify the explicitly approved reviewed ticket, not a manual comprobante or fiscal number. |
| `AES_KEY` | Existing credential-decryption configuration, unchanged. Do not read or change its value as part of offline preparation. |
| `ARCA_UNCERTAIN_GRACE_MS` | Existing recovery grace override, unchanged. Production's default is at least ten minutes. Do not shorten it to bypass uncertain outcomes. |

The approved invoice must retain its immutable production approval snapshot, matching the current reviewed source and emitter context. The emitter CUIT and point of sale come from that snapshot, not the representative's certificate identity. The selected path admits only Factura C, monotributista, PES (ARS), exchange rate 1, and the explicit anonymous consumidor-final review mode. It accepts concept 1 (products) or 2 (services). Services require an ordered service period and a payment due date on or after the invoice date. Existing identification, amount, date and legacy-reservation restrictions remain. Mixed concepts, A/B, credit notes, other currencies, other issuer conditions, identified recipients, changed snapshots and manual/direct adapter calls do not receive production admission.

Production Excel import stages one service invoice in Revisión and shows its internal ID. Set `ARCA_PRODUCTION_PILOT_INVOICE_ID` to that ID before approving it. Import, approval and confirmed emission are separate operations. Use the invoice action to request issuance for the selected invoice.

Admission is process-local evidence attached to the exact validated input and reserved request, not a caller-supplied boolean or a copied idempotency string. Copying a reviewed input into the manual service does not confer admission. The fiscal identity stays `invoice:<id>:approve`; no environment suffix or new reservation scheme is introduced. Existing environment-scoped series claims, advisory locks, credential/endpoint TA cache, durable reservations and consultation-first reconciliation remain in place. Historical reservations of unknown provenance are not relabeled or reopened for production.

Gateway factories require the exact official WSAA, WSFE and Padrón endpoint set for `ARCA_ENV`. Mixed sets and unofficial URLs reject before authentication. Constructing a read-only gateway does not read credentials or contact ARCA; an actual consultation still requires separate live authorization. An enabled dependency override cannot override a disabled configured switch. Canonical recovery may consult existing reservations while issuance is off, but never issues a replacement automatically.

### Later activation, not performed here

1. Complete T4's independent verification of the T2 core and T3 boundaries. Offline checks alone are not final readiness.
2. Under separate authorization, verify the representative's delegation and the emitter's correct production point of sale without conflating their identities. Do not migrate identity or replace Neon.
3. With issuance still disabled, select the reviewed, not-yet-approved real ticket by its internal ID using `ARCA_PRODUCTION_PILOT_INVOICE_ID`. Review it in the production fiscal environment, including issuer, point of sale, recipient, date and amount. Do not reuse a homologation approval. No real invoice ID is recorded in this document.
4. Only under separate explicit authorization to prepare the live dispatch, configure `ARCA_ENV=production`, the same selected ID and `EMISSIONS_ENABLED=true` consistently for the application and worker through the existing secure configuration mechanism. Inspect pending jobs first; approval is not a read-only preview. No configuration is activated by this task.
5. The human's final approval in the application persists the production snapshot and schedules the real emission. Do not click approve as a preflight test or approve before this final live step is authorized.
6. Keep the same selected invoice and canonical idempotency key for retries. If the result is uncertain, disable issuance and use authorized read-only reconciliation after the safety interval. Never change the selected ID or reserve a new number to work around uncertainty.

## T3: environment-aware diagnostics and approval boundaries

Credential authentication and point-of-sale reports carry the configured fiscal environment. Both accept the strict `resolveArcaEnvironment` contract, including the default homologation environment when absent, and reject malformed configuration before reading stored credentials or clients. Production uses only the official production WSAA/WSFE endpoints; browser requests cannot select an endpoint, service, emitter CUIT or point of sale. Authentication remains an authentication-only check, and the PV query remains a fiscal read. Both remain available with `EMISSIONS_ENABLED=false` and do not enable issuance.

Durable authentication tickets retain the existing endpoint/certificate/service cache key. Credential report cooldowns also include the fiscal environment; PV cooldowns include the environment, endpoints, credential identity and client snapshot. Switching fiscal environments cannot reuse a report from the other environment. UI workflows reject responses for a different environment, certificate or client snapshot, and labels explicitly distinguish homologation from production.

The certificate belongs to the representative and need not contain the emitter CUIT. The emitter CUIT still comes from the stored client and immutable approval snapshot. Running the application in development mode does **not** mean ARCA homologation: `ARCA_ENV` controls the fiscal environment independently. No identity migration, configuration activation or Neon replacement is required.

Before loading the approval database or dispatching an emission event, the production approval route checks the selected invoice ID and displayed pilot scope. Inside the locked approval workflow, the stored row/client scope is checked again before approval mutations, audit events or a recipient lookup. Only the selected monotributista/anonymous-consumer-final reviewed ticket can be approved for this production pilot. The existing immutable-snapshot comparison still rejects stale confirmation; a plausible browser snapshot cannot override stored context.

Delayed production jobs require explicit selected invoice IDs instead of scanning all approved invoices. T2's canonical emission boundary still rechecks selection, immutable approval, current reviewed context and fiscal scope before reserving a number or calling issuance. A changed ticket or selected ID does not receive admission. Retry identity and unknown legacy provenance behavior are unchanged.

The existing environment review, explicit confirmation and PDF provenance presentation remain in place. The fiscal preview now correctly describes the approval date in Argentina rather than UTC. Offline tests preserve homologation warnings, PDF/QR behavior and unknown-provenance restrictions. No browser or real application was run, and no live readiness is claimed.

### T3 bounded correction evidence

The three previously reported failures were reproduced with the exact focused offline command: exit 1, 96 passed and 3 failed. Two diagnostic expectations incorrectly treated the now-supported literal `NULL` sentinel as unavailable, including a padded `CAE` case whose whitespace normalization already existed. The recipient-flow expectation now pins the exact dependency-environment mismatch error that intentionally precedes approval checks. No production guard or diagnostic implementation was weakened.

After correction, the same command exited 0 with 100 tests passing across three files. Diagnostic success tests assert exact CLI exit/stdout/stderr, preserved raw spacing, one mocked request and unchanged cache entries with no writes or deletions. TypeScript `pnpm exec tsc --noEmit --incremental false` exited 0.

A temporary `compare.sh` plus `compare.cjs` harness compared five safe `HEAD` sources (the two credential/PV services, their two UI workflows, and the shared WSFE parser) against the working tree. It used installed TypeScript transpilation, loaded the offline setup before application code, fixed time to `2026-11-01T12:00:00Z`, and supplied synthetic certificate metadata, credential repository/decryption and WSAA ticket-cache doubles. WSFE used the real public parser with an injected fake fetch. No real credentials, database or network were used. This checks consumer behavior, not cryptographic authentication or live WSAA transport.

Across 28 explicit-homologation cases, 26 serialized results/state traces/request traces were byte-identical. Both subprocesses exited 0 with empty stderr. The other two cases differed only in the intended T3 environment-neutral error wording: `en homologación.` became `en el ambiente ARCA configurado.` for stale credential reports and PV provider errors. The final comparator explicitly allowed only that exact wording replacement in those two named cases; it retained unmodified stdout/stderr/exit captures for both runs. The initial strict byte comparison exited 1 and exposed those two wording differences; no behavioral regression was found. Cases included service success, unavailable credentials/client, identity mismatch, authentication/provider/HTTP failures, repeated-check reuse, CAE/CAEA, pre-existing padded CAE, blocked/deregistered/invalid/unknown points, workflow save/reset/check, stale reports and network failure.

These are bounded local checks for S2–S5, with S1/S4 isolation preserved and no S6 provider changes. The full offline suite and independent verification remain T4 responsibilities. No production readiness or issuance authorization follows from this evidence.

## T5: bounded production WSAA acquisition (S4, S7)

Production WSAA acquisition now allows 30,000 ms instead of 8,000 ms, so the outer acquisition deadline no longer expires before the existing 20–25 second transport budgets. Production HTTP remains 20,000 ms; official homologation retains 25,000 ms HTTP and 30,000 ms acquisition. The 65,000 ms query budget, 70,000 ms UI budget and fiscal uncertain-outcome grace are unchanged. This does not add retries, eviction, forced login, identity changes or issuance permission.

Deterministic offline tests exercise a production acquisition completing at 20 seconds, durable-store reuse without another login, failure at exactly 30 seconds, and late read/transport completion without a new transport call or cache write. Existing certificate/endpoint/service identity, retry cleanup and hung-write tests remain covered. The synthetic `https://homologacion.example` fixture is not the official homologation endpoint and follows the production timeout branch; its old 8.1-second expectations were deliberately updated. The official homologation test still remains pending at 29,999 ms and times out at 30,000 ms.

The focused command was run before and after the source change:

```sh
pnpm exec vitest run --config vitest.offline.config.ts --configLoader runner src/adapters/arca/timeouts.test.ts src/adapters/arca/credential-ta-cache.test.ts src/lib/credentials/connection-check.test.ts src/lib/clients/points-of-sale.test.ts src/lib/emission/comprobante-emission-service.test.ts
```

RED exited 1: 8 failed, 85 passed across five files. The intended early deadline also produced one unhandled assertion rejection in the new success test; its promise observation was corrected without weakening the success assertion. GREEN exited 0: 93 passed across five files, with no such warning/error. Both runs had an explicit 30-second command timeout. `pnpm exec tsc --noEmit --incremental false` exited 0 with empty output.

One temporary-free Node heredoc transpiled `git show HEAD:src/adapters/arca/timeouts.ts` and the changed file in memory using installed TypeScript. It compared eight environment inputs spanning both helper branches, including fallback inputs, and every exported constant. Exit 0, empty stderr; the exact final stdout line was `PASS: all callMs unchanged; homologacion full tuple and all exported constants unchanged; only fallback/production acquisitionMs 8000 -> 30000.` This preserves the shared HTTP-budget inputs used by gateway transport and uncertain-grace calculation; no history-dependent test was committed.

No ARCA call, credential/environment-file read, live database access, runtime startup, build, browser check or issuance was performed. The previous remote timeout does not establish that a longer acquisition deadline will fix credentials, delegation or network connectivity. Full-suite execution and independent verification remain parent-owned; these focused offline results are not live-readiness evidence.

Focused T2 checks use the same offline runner, for example:

```sh
pnpm exec vitest run --config vitest.offline.config.ts --configLoader runner src/lib/emission/environment.test.ts src/lib/emission/production-pilot.test.ts src/lib/emission/review-emission-service.test.ts src/adapters/arca/arca-gateway.prod.test.ts src/adapters/arca/emissions.test.ts src/jobs/recover.test.ts
```
