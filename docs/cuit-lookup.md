# Look up a CUIT without emitting invoices

The **Consulta de CUIT** page (`/cuit-lookup`) performs an authenticated, read-only Constancia lookup in the server's validated environment: `ARCA_ENV=homologacion` or `ARCA_ENV=production`. Production returns real fiscal data and is labeled **Producción: datos fiscales reales**. Homologation remains explicitly labeled **Homologación: datos de prueba; no acredita situación fiscal real**. Neither environment establishes eligibility to issue invoices.

## Quick path

1. Save a usable certificate/key pair in **Credenciales ARCA**. Its public subject must identify a valid CUIT; WSAA authorization for `ws_sr_constancia_inscripcion` is required.
2. Open **Consulta de CUIT**, enter a CUIT (spaces/hyphens accepted), and submit. The checksum is validated locally and again on the server.
3. Read the result: queried CUIT, environment, source, optional name, IVA condition, current monotributo category and economic activities when supplied, and query time. Missing data does not mean exemption, and a missing homologation record says nothing about production. Any checksum-valid CUIT can be submitted under the existing accountant session; provider authorization is still required.

## Safety and interpretation

- Only the exact values `ARCA_ENV=homologacion` and `ARCA_ENV=production` enable the endpoint; missing or invalid values fail closed before database or credential access. The server pins the matching WSAA and Constancia URLs; clients cannot choose the represented CUIT, service, environment, or endpoint. This local selection does not change global endpoints, issuance configuration or saved credentials.
- `getPersona_v2` sends the certificate's CUIT as `cuitRepresentada` and the submitted CUIT as `idPersona`. Authorization still depends on the provider's relationships; the application never claims the certificate alone grants access.
- Only explicit `AC` tax registrations are classified: 20 → monotributista, 30 → RI, 32 → exento. Conflicting, malformed, inactive, or unknown IVA evidence remains undetermined. Regime-block presence and CUIT prefixes are not classification evidence; 33/34 are not mapped to exento.
- Structured provider errors are failures, except the exact documented no-person result with matching target identity. The UI distinguishes no person, no supported condition, ambiguous data, and protocol errors.
- No clients, payers, registrations, invoices, or emission flags are changed. Only the existing certificate/WSAA-endpoint/service-scoped TA cache may be written. The legacy emission adapter is intentionally unchanged; its older block-presence classification is **not** used by this page.

## Fiscal profile contract and dashboard reuse

`POST /api/padron/lookup` retains its authenticated, same-origin `{ cuit, fingerprint }` request and no-store response. The additive `PadronLookupReport` contract in `src/lib/padron/contract.ts` includes:

- `environment`: `production` or `homologacion`; `source`: `ws_sr_constancia_inscripcion`; `checkedAt`: ISO query timestamp.
- `fiscalProfile.monotributoCategory`: `null` when unavailable, malformed or contradictory, otherwise `{ category, id, description, period }`. `category` is A–K parsed from the provider's description, including descriptions such as `B LOCACIONES DE SERVICIO`; `id` is the provider's numeric identifier, not a category-letter mapping. `period` is the supplied YYYYMM initial-state period, **not a category history**.
- `fiscalProfile.activities`: supplied monotributo and general-regime activities as `{ id, period, description? }`, with numeric IDs and valid YYYYMM periods. Missing or malformed entries are not fabricated. The list reads `datosMonotributo.actividad`, the legacy `actividadMonotributista` field, and `datosRegimenGeneral.actividad`, in that order. Entries are deduplicated by numeric ID plus period, retaining first-seen ordering and the first available description; a later description fills an earlier missing one. Distinct periods remain distinct, and activity history is not inferred.

`parseFiscalProfile(xml, targetCuit)` in `src/lib/padron/fiscal-profile.ts` reuses the existing strict `parsePadronLookup` for identity, IVA, name and provider-error handling. It exports `FiscalProfile`, `MonotributoCategory`, `MonotributoCategoryLetter`, `FiscalActivity` and `FiscalProfileData`. `isPadronLookupReport` and `isFiscalProfile` are browser-safe validators exported from `contract.ts`.

For a later dashboard's explicit refresh, reuse the same endpoint or server-side `lookupCuit(db, env, cuit, fingerprint)` rather than bypassing authentication or the shared credential TA cache. These reports require no schema changes and do not store fiscal profile data. A failed request supplies no successful fiscal report; a consumer must keep that failure separate from historical import and never infer fiscal values from it. There is no automatic polling or emission path.

## Bounds and limitations

Incoming JSON is limited to 1 KiB/2 seconds. Provider responses are limited to 1 MiB/25 seconds per call and the lookup to 65 seconds total. The browser has an independent 70-second deadline. Input/credential changes and unmount cancel the view and discard late results; credentials are rechecked before returning a server result.

An in-process, bounded attempt map scoped to the selected Padrón endpoint and credential identity deduplicates the same query and applies a 15-second credential-wide cooldown to different CUITs. Results cannot outlive their certificate or TA. This is not a distributed rate limiter: separate server processes have separate cooldowns. Shared TA acquisition remains single-flight within one process.

Offline tests cover protocol fixtures and safety controls, not acceptance by ARCA. No universal public test CUIT with guaranteed data is promised. Production registration evidence is only the information explicitly returned by Constancia at query time. Full account eligibility and readiness to invoice cannot be inferred from any result here.

## Safe SOAP Fault diagnostics

A SOAP Fault remains a failed query, including when returned with HTTP 200. The page shows only the stage, category, HTTP status, correlation reference, and a fixed subtype: `validation-rejected` for the WSDL-defined `SRValidationException` detail; `unclassified` otherwise. Neither subtype identifies a specific authentication, authorization, or target-data cause. Provider fault messages, credentials, and personal data are never echoed or logged. The WSDL declares no numeric code in this fault detail.

If a fault persists, share only those displayed diagnostics and the reference. Do not share SOAP bodies, headers, tokens, certificates, private keys, or browser network exports.

## Public protocol references

The [ARCA Padrón manual, v4.1](https://www.afip.gob.ar/ws/WSCI/manual_ws_sr_ws_constancia_inscripcion.pdf), §2.5 and §3.2, and the [public homologation WSDL](https://awshomo.arca.gob.ar/sr-padron/webservices/personaServiceA5?WSDL) specify the current `awshomo.arca.gob.ar` endpoint, `getPersona_v2`, namespace `http://a5.soap.ws.server.puc.sr/`, ordered unqualified parameters (`token`, `sign`, `cuitRepresentada`, `idPersona`), and empty SOAPAction. The [production WSDL](https://aws.arca.gob.ar/sr-padron/webservices/personaServiceA5?WSDL) confirms its separate `aws.arca.gob.ar` address; the server uses that address only for the validated production environment, paired with production WSAA. The browser cannot select the environment. Tax IDs 20/30/32 are identified in the [official WSFE manual](https://www.afip.gov.ar/fe/ayuda/documentos/wsfev1-RG-4291.pdf). Only public documentation/WSDL GETs were used to verify this contract; no authenticated provider call was made. Updating the previous AFIP-host constants aligns with current documentation but does not establish the cause of a previously observed SOAP Fault.
