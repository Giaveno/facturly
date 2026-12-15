# Excel invoice intake and explicit issuance

Receipt intake retains individual review. Excel intake uses an editable preview and one explicit confirmation to save valid new rows atomically. In homologation it approves consumer-final invoices and sales whose recipient IVA condition matches the preview at confirmation. Unresolved or changed conditions go to Review. Both share immutable approval and separate explicit issuance. Approval leaves an invoice ready to issue; only a separately confirmed, durable request can enqueue issuance. Excel rows have their own source records: they are never represented as OCR results or fabricated receipt photos.

Development verification uses synthetic workbooks, isolated PGlite databases and fake gateways only. No ARCA issuance requests are permitted during development, including homologation. This feature does not authorize production rollout.

## Accountant workflow

1. Open a receipt in **Revisión de comprobantes**, correct its data if needed, then confirm review.
2. Choose **Aprobar** and confirm the displayed fiscal snapshot. For a CUIT, first verify the receiver's IVA condition and review the displayed invoice class. The invoice enters **Pendientes de facturar**. Approval sends no emission event.
3. Choose **Facturar comprobante**, or use **Facturar lote aprobado** from the scoped review screen or Lotes. Confirm the separate fiscal-emission warning.
4. Use **Actualizar emisión** to inspect each invoice's queued, processing or completed result. Final fiscal records remain available in Facturas.
5. If scheduling fails, use **Reintentar programación**. Use **Reintentar solicitud original** only when the original attempt is terminal and the interface offers it. Do not invent another request identifier or edit the approved data to retry.

A new batch request rejects the entire selection if any actionable receipt is still unapproved, including extraction that is pending/failed and rows without a materialized invoice. Rejected non-sales and invoices already issued are excluded. Merely reviewed rows are not approved automatically.

## Approval, requests and fiscal state

| State | Meaning |
| --- | --- |
| `REVIEWED` | Human review confirmed; approval is still required. |
| `APPROVED`, no request | Immutable approval retained; ready to issue, not queued. |
| Request item `queued` | Explicit request stored; dispatch may still need recovery. |
| Request item `processing` | The request executor is attempting canonical emission. |
| Request item `completed` | A per-invoice outcome is stored, including failures. |
| Canonical approved/uncertain/rejected result | Takes precedence over request queue hints in review and batch counters. |

`QUEUED` is a read-model projection, not a new invoice enum value. OCR extraction in progress still belongs to Procesando. Pending fiscal issuance prevents batch closure just as other unfinished work does.

The approval snapshot, issuer, recipient, fiscal date and `invoice:${invoiceId}:approve` fiscal idempotency key are unchanged. Waiting does not silently refresh a fiscal date: ARCA's existing date-window validation can reject an old approval. Resolve stale approvals through an authorized fiscal workflow rather than rewriting their snapshots or reservations.

## HTTP contract

All new GET and POST handlers reuse `requireAccountantSession` and `assertSameOrigin`. Identifier validation precedes database access. The same-origin helper retains its existing behavior for requests without an Origin header; authentication is still required.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/invoices/[id]/approve` | Approve the displayed `expected` snapshot; return `APPROVED` without dispatch. |
| `POST /api/invoices/[id]/emit` | Explicitly request one approved invoice. |
| `POST /api/batches/[id]/emit` | Explicitly request the batch's complete approved actionable selection. |
| `GET /api/invoices/[id]/emit` | Read requests owning that invoice, including its original batch request. |
| `GET /api/batches/[id]/emit` | Read individual and batch requests associated with that batch's invoices. |

Emission POST bodies require a caller-generated UUID and explicit confirmation:

```json
{
  "confirmed": true,
  "requestId": "11111111-1111-4111-8111-111111111111",
  "retry": false
}
```

For an explicit retry, also include the `attempt` UUID returned by GET or the original POST. A retry without a valid observed attempt returns 400 before database access.

The server derives invoice IDs from the authenticated route scope, not a client-supplied list. It atomically stores the scope, sorted immutable IDs and per-invoice ownership. Reusing an identifier for another scope returns 409. Concurrent overlapping requests cannot acquire the same invoice: conflicts identify the original request so the UI can recover it.

A saved request returns 202 with its durable `request`, a `dispatched` boolean and Spanish guidance. A dispatch failure still returns 202 with `dispatched: false`: the work is saved, but scheduling is pending. This does not mean ARCA accepted an invoice. Invalid confirmation/identifiers return 400; unauthorized and cross-origin requests return 401/403; state or ownership conflicts return 409. Emission configuration failures retain their existing 503 codes.

## Durable replay and recovery

- `emission_requests` binds a request UUID to its original route scope and invoice IDs. Neither field changes on replay, even if another receipt is later appended to the batch.
- `emission_request_items.invoice_id` is the unique durable owner. Do not delete ownership records to force a retry.
- Scheduling sends `emit/batch.requested` with `requestId`, `attempt` and the event idempotency key `${requestId}:${attempt}`. The job verifies persisted membership, current attempt and admission before constructing the gateway. It never infers a selection from all APPROVED invoices.
- If dispatch fails or its response is lost, plain replay (`retry: false`) sends the same attempt/key, which the event system can deduplicate. Recovery is explicit, not an automatic sweep of approvals.
- The UI's explicit `retry: true` also supplies the observed `attempt` UUID. Under a request lock, it starts one new attempt for unfinished work or `failed_transient` results. This recovers interrupted/exhausted job attempts as well as scheduling failures. Successful and permanent outcomes remain stored; the scope and invoice IDs remain fixed. Repeated/concurrent retries carrying the old observed attempt return the already-created current attempt rather than forking again.
- Each invoice has its own job checkpoint. Attempt checks before processing and before persistence reject stale work. Canonical fiscal idempotency and series claims still protect duplicate or interrupted execution.
- A retry cannot replace an uncertain reservation with a new fiscal number. Existing canonical consultation/reconciliation rules remain authoritative. Permanent rejection or collision requires fiscal review rather than another automatic issuance attempt.

When a batch contains an invoice already owned by another pending individual request, recover/finish that original request first. A new batch request does not steal it. After successful issuance, a new batch request excludes the issued invoice and can select the remaining approved work.

Old events containing only `invoiceIds`, and events omitting a selection, are rejected. Existing APPROVED rows are not backfilled into requests. They require a new explicit confirmation.

## Safety and migration

Production defaults to the individual pilot. The optional Excel batch pilot requires manual approval, a server-selected summary digest, explicit operator confirmation and matching worker configuration. Its limits are 10 invoices, ARS 100,000 each and ARS 500,000 in total. The stored scope for this pilot is `batch:<uuid>:<digest>`. The API returns the original scope and a separate `pilotBinding` for retries. All original rows count toward the caps even after partial completion. Both pilots enforce the master emission switch. Scheduled recovery only consults and reconciles existing reservations. See [production checklist](checklist-salida-produccion.md).

Migration `0016_explicit_emission_requests.sql` adds only the two request tables, ownership foreign keys and item-state constraint. Its snapshot extends the pre-existing 0015 historical-import snapshot and its journal entry follows 0015. Generation does not apply the migration to a configured database. Existing historical evidence and receipt data remain unchanged.

## Offline verification

Use `vitest.offline.config.ts`: it blocks external network access and application credential configuration. Database tests use fresh in-memory PGlite instances and generated migrations; gateways and transports use synthetic data.

Coverage includes approval without dispatch, endpoint session/origin/confirmation gates, batch rejection without partial ownership, immutable request replay, overlapping ownership, dispatch recovery, unfinished/transient-only retries, idempotent retry intent, stale attempts, canonical replay, safe job summaries, queue projections and migration metadata/preservation. Existing receipt review, batch closure, fiscal reservations and production-pilot regressions remain part of focused verification.

Typechecking uses `pnpm typecheck --incremental false` to avoid repository build metadata. Browser interaction/layout verification and independent feature-level verification remain separate T4 evidence. T3 includes a synthetic persisted Excel lifecycle; server-markup tests are not a claim of browser proof.

## XLSX template and pure parser (T2)

`generateInvoiceTemplate()` in `src/lib/invoice-import/template.ts` returns downloadable XLSX bytes (`Uint8Array`). The authenticated template endpoint sets the XLSX content type and attachment filename. Generation performs no persistence, network calls or issuance. The single sheet is `Facturas`; A1 is `facturly-invoices-v1`, row 2 contains the exact headers below and invoices start at row 3. The empty template contains no example sales or formulas. Do not rename the sheet, version or headers.

### Exact columns

| Column | Spanish header | Input contract |
| --- | --- | --- |
| A | Referencia externa | Required stable, case-sensitive sale identifier, 1–100 ASCII characters. Start with a letter/number; subsequent characters can also be `.`, `_`, `:`, `/`, `-`. No whitespace normalization. |
| B | Fecha | Required calendar date as `YYYY-MM-DD` text, or a date-formatted Excel integer serial. Bare numeric serials, fractional days and fictitious 1900-02-29 are rejected. Both Excel date systems are supported. |
| C | Modo de destinatario | Exactly `Consumidor final` or `Identificado`; never inferred from other cells. |
| D | Nombre del destinatario | At most 200 characters after trimming; required for `Identificado`, optional for `Consumidor final`. Not the item description. |
| E | CUIT del destinatario | Required valid CUIT for `Identificado`; spaces/hyphens normalize away. Must be empty for `Consumidor final`. |
| F | Descripción | Required actual item description, up to 500 characters, preserved verbatim including surrounding spaces. Whitespace-only descriptions are rejected. |
| G | Concepto | `1 - Productos`, `2 - Servicios`, `3 - Productos y servicios`, or their numeric values 1/2/3. Services are never converted into products. |
| H | Cantidad | Blank defaults to `1`. Otherwise positive plain decimal, up to 15 integer digits and 3 decimal digits. Normalized to decimal text without redundant zeros. |
| I | Precio unitario | Required positive gross price, including applicable IVA, with at most two decimal digits. |
| J | Total | Required positive gross invoice total, exactly quantity multiplied by unit price. Fractional-cent products, rounding and unsafe-integer overflow are rejected. |
| K | Alícuota IVA | For selected RI issuer: exactly `10.5`, `21` or `27` as numeric value or decimal text. For monotributista/exento issuers: empty, because C invoices do not discriminate IVA. No inferred zero/exempt rate. |
| L | Servicio desde | Required real ISO/Excel date for concepts 2/3; empty for products. |
| M | Servicio hasta | Required real ISO/Excel date for concepts 2/3, equal to or later than L; empty for products. |
| N | Vencimiento de pago | Required real ISO/Excel date for concepts 2/3, equal to or later than fiscal date B; empty for products. |

Amounts accept ordinary decimal text such as `1234.56` or numeric cells, without thousands separators, currency signs, decimal commas or percentage signs. Numeric monetary cells at or above 10^13 pesos are rejected because Excel cent precision is ambiguous; exact decimal text can reach the safe integer centavo limit. All parsed amounts are integer centavos. Multiplication uses integer arithmetic and does not silently round. For fractional quantities, the resulting gross total must still be an exact number of centavos. A simple valid row is:

```text
sale-001 | 2026-11-03 | Consumidor final | [empty] | [empty] | Product description | 1 - Productos | [empty] | 0.29 | 0.29 | [empty] | [empty] | [empty] | [empty]
```

This example assumes a selected monotributista/exento issuer. Existing domain CUIT validation, `SUPPORTED_TAX_RATES` and `ANONYMOUS_IDENTIFICATION_THRESHOLD_CENTS` remain authoritative. Anonymous totals from $10,000,000 require identification. Unknown recipient fiscal condition is not guessed: the existing fiscal workflow resolves it before approval. Issuer/client identity, environment, point of sale, invoice type and recipient fiscal condition are not workbook inputs. `issuerCondition` must be supplied from the selected trusted configuration, not an upload field. Net/IVA derivation and canonical pre-emission validation remain downstream domain responsibilities.

Canonical validation, approval snapshots, persisted comprobantes and the WSFE adapter now carry optional `serviceFrom`, `serviceTo` and `paymentDue` fields. Existing product callers can omit all of them. Concepts 2/3 require every date, real calendar values, an ordered service period and payment due no earlier than the fiscal date. No dates are invented. WSFE receives Concepto, FchServDesde, FchServHasta and FchVtoPago; reconciliation compares the actual service dates before accepting prior authorization. Product requests continue to omit service fields.

For Excel, B is the requested fiscal issue date. Preview and approval display that date; approval does not replace it with today. The existing fiscal date window is checked at approval and emission. Receipts retain their existing rule: their image date is evidence, while fiscal approval uses the approval date in Argentina. The existing conservative five-calendar-day emission window remains unchanged.

### Public API for T3

- `parseInvoiceWorkbook(input: InvoiceParseInput): InvoiceParseResult` in `src/lib/invoice-import/parser.ts` never persists or approves rows. Input contains `bytes` and trusted `issuerCondition`.
- `InvoiceParseResult` contains `templateVersion: string | null`, valid normalized `rows` and aggregated `errors`. A valid empty template has no rows/errors. Preview can display valid rows alongside every semantic error; confirmation must reject an erroneous workbook rather than silently import only the valid subset.
- `NormalizedInvoiceRow` carries physical worksheet `row`, `externalReference`, ISO `date`, domain `recipientMode`, `recipientName`, normalized `recipientCuit`, verbatim `description`, canonical `concept: 1 | 2 | 3`, optional ISO service/payment dates, decimal-string `quantity`, `unitPriceCentavos`, `totalCentavos` and `taxRate` (null for C invoices). It deliberately contains no fiscal approval or issuance state.
- `InvoiceImportIssue` carries physical `row`, Excel-letter `column`, Spanish `header`, stable `code` and Spanish `message`. Structural/security failures have null row/column/header and no valid rows. Semantic failures are aggregated across every nonempty row, not thrown at the first bad invoice. Duplicate references mark every occurrence invalid, including a previously valid occurrence.
- `InvoiceParseInput`, `InvoiceParseResult`, `NormalizedInvoiceRow`, `InvoiceImportIssue`, `InvoiceImportErrorCode`, `INVOICE_HEADERS`, `INVOICE_TEMPLATE_VERSION`, `INVOICE_SHEET_NAME` and `MAX_INVOICE_ROWS` are exported directly from `src/lib/invoice-import/contract.ts`.

An external reference denotes a sale, not its amount, row position, filename or file hash. Keep the same reference on retry/re-upload and use different references for legitimate separate equal-amount sales. The parser detects duplicates within the workbook; persistence enforces durable uniqueness per selected client and external reference. Confirmation binds the file digest to the trusted client configuration and environment, reconciles identical normalized content as a replay, and rejects changed content for an existing reference as a conflict. Reordering rows or regenerating ZIP bytes must not create a new invoice. A parser-only result cannot prevent duplicates across uploads without that persistence constraint.

### Workbook security and limits

The shared `readSafeWorkbook(bytes, limits)` in `src/lib/xlsx/safe-workbook.ts` extracts the previous historical parser's ZIP/XML boundary without relaxing it. `SafeWorkbookError` exposes its stable `code`; history translates it back into `HistoryImportError`. History keeps its 20,002-row/28-column limits and fiscal evidence rules. Invoice templates allow 1,000 invoice positions plus two header rows, 14 columns and one worksheet; a tested 30-row workbook is well within those limits. Sparse empty rows still consume their physical positions.

Both parsers reject files over 5 MiB compressed or 25 MiB expanded, oversized dimensions/cell counts, encrypted/ZIP64/unsupported ZIP methods, unexpected entries, traversal paths, duplicate entries, divergent local/central metadata, corrupt sizes/CRC, malformed XML, DTD/entities, external links and actual formula nodes (including namespaced, shared and uncached formulas). Only allowlisted OOXML parts and empty known ZIP directories are accepted. Formula detection occurs on raw validated XML before SheetJS can discard uncached formulas. Literal strings, escaped tags, comments and CDATA containing formula-like text remain text, preserving historical behavior. ZIP acceptance is intentionally strict; unsupported Excel features should be removed rather than bypassing the safety reader.

## Excel intake workflow and HTTP

With billing disabled, expand **Simulación del lote** in a validated preview to see count, net, VAT and total by invoice type. The calculation only considers new rows, separates unresolved recipients and lists fiscal validation failures by Excel row. It uses the existing preview evidence, creates no fiscal records and never changes the production pilot. Normal preview may query Padrón. For a fully offline rehearsal use `pnpm run simulate:abc`.

Open **Importar facturas desde Excel** from the existing upload company selector, or **Importar Excel** in navigation. Select an existing issuer, download the template, fill it and choose **Vista previa**. Preview creates no invoices or receipts and lists errors across included nonempty rows. Every included error must be corrected or its physical source row explicitly excluded; confirmation never imports a silent valid subset. Review the explicit fiscal dates, recipient, description, quantity, gross unit price and total, then explicitly confirm the corrected preview. New anonymous consumer-final invoices go to **Pendientes de facturar**. Preview checks each distinct new CUIT against Padrón with up to four concurrent queries and displays the resulting IVA condition and invoice class. Confirmation sends the displayed conditions in `expectedConditions` with the preview binding. The server checks verified CUITs again before locking the company. Sales with consistent evidence go to **Pendientes de facturar**. Missing, ambiguous, unavailable or changed conditions go to **Revisados**. Request issuance separately after approval. Preview corrections, including invalid extracted values, remain local until revalidation and confirmation. External references remain immutable; already registered and conflicting rows cannot be edited or reapproved here, but can be excluded from this import. Preview trash excludes a source row; it never deletes a stored invoice. Click an individual value to edit it in that same table cell. The compact genuine shadcn Table, Button and Input follow existing CSS-module tokens without adding Tailwind; existing shadcn Select provides accessible choices. References appear below physical row identifiers, money is right-aligned in ARS, and horizontal scrolling stays inside the table with sticky trash actions. Expand **Datos fiscales y destinatario** for concept, IVA, service/payment dates and optional consumer-final recipient fields. Recipient mode, name and CUIT, concept and IVA, and both service dates each have their own accessible control. Enter applies locally, Escape cancels, and leaving the control applies. The 13 fields remain editable on new or invalid rows; matched/conflicting data is visibly read-only. Every row has an **Excluir fila N de esta importación** trash action, including matched/conflicting rows. Exclusion immediately hides that physical row while retaining its original draft and corrections for provenance. There is no persisted deletion or workbook rewrite. The backend selection contract is documented below. Every committed field change or exclusion immediately disables confirmation and automatically requests server preview with the original file, complete corrections and exact next selection. **Validando cambios…** appears next to the table while pending; only the latest successful response restores a validated binding. Valid remaining rows then enable confirmation. On request failure, corrections and exclusions remain local, confirmation stays disabled, and **Reintentar validación** beside confirmation resends that exact snapshot. Removing the last row makes no server request and never approves an empty selection. Active editing also disables confirmation; Escape and unchanged values preserve the previous validated binding without a request. Included/excluded counts update immediately; dirty totals and validation counters remain pending, never presented as validated. After validation, totals use only included normalized rows. A mixed preview separates the total for new sales from the amount already registered and the overall selection. Renaming the file does not make a sale new. An all-matched selection disables confirmation. Excluding every row displays an empty selection and keeps confirmation disabled. Processing disables editing, trash and duplicate submission. File or issuer changes invalidate outstanding responses. Blank quantity defaults to 1; amounts are decimal pesos, not centavos. Network errors and 409 conflicts retain corrections but require revalidation. File or issuer changes clear corrections and exclusions. The confirmation submits the exact validated corrections once and reports new approvals, invoices saved for review, and existing matches separately. Follow **Abrir en Revisión** for unresolved cases or **Ver facturas pendientes de emisión** for approved invoices. No per-row approval or issuance requests are sent by this screen.

All endpoints require an accountant session. POST endpoints require an explicit same-origin Origin header. Downloads also reject a supplied foreign Origin. Responses are private/no-store. The selected existing client is the `clientId` query parameter; issuer configuration is loaded server-side, never accepted from worksheet cells.

| Endpoint | Body and result |
| --- | --- |
| `GET /api/invoice-import/template?clientId=UUID` | XLSX attachment; no persistence. |
| `POST /api/invoice-import/preview?clientId=UUID` | Multipart original `file`, optional JSON-text `overrides` and `selection`; returns canonical selection/count, editable `drafts` for **all** nonempty physical rows, included valid normalized `rows`, included semantic errors, reference dispositions and `binding`. No persistence. |
| `POST /api/invoice-import/confirm?clientId=UUID` | Multipart original `file`, the exact previewed `overrides` and `selection`, `binding`, `confirmed=true`; checks the original workbook and reparses included corrected rows under a client lock in one transaction. Returns the receipt, new approval and review counts, replay status and work-queue links. |
| `POST /api/invoices/[id]/excel-source` | Current observed `revision`, recipient/item data, integer-centavo prices/total and explicit dates. Valid changes increment revision and require a fresh review. |
| `DELETE /api/invoices/[id]/excel-source` | Removes an unapproved row from review without image I/O; retains its reference tombstone and import provenance. |

The binding is a content/configuration fingerprint, not an authentication credential. Changed bytes, selected issuer configuration or environment require a fresh preview (409). Invalid confirmation is 400; an erroneous or empty workbook is 422; a reference reused for different content is 409. The transaction rolls back all new rows on any conflict. Identical file replay returns the original receipt. Regenerated/reordered files match immutable normalized content without using physical row position, filename or total as sale identity. A new receipt records matched/new counts without duplicating invoices. Deleted references remain reserved; replay never silently resurrects them.

Excel details show file, original worksheet row, external reference, revision and real item/service data without fetching an image. Preview corrections happen before persistence, not through per-invoice HTTP mutations. Confirmation uses the canonical approval workflow for anonymous and verified recipients. Unresolved invoices enter REVIEWED without an approval snapshot. The audit records one `excel.confirmed` accountant decision plus canonical `invoice.approved`, never a fabricated second `invoice.reviewed` action. Only newly inserted invoices traverse approval; matched, replayed and tombstoned sources remain untouched. Existing legacy unapproved Excel rows retain revision-bound correction/review endpoints. Manual receipt review is unchanged. Explicit issuance remains a separate action. Description, decimal-string quantity, gross integer-centavo unit price and total survive snapshot matching and canonical emission. WSFE receives fiscal totals; the detailed item remains in the canonical local invoice. History-import fiscal evidence remains outside this emittable source model.

### Editable preview contract for T5

Types are exported directly from `src/lib/invoice-import/contract.ts`: `InvoiceEditableDraft`, `InvoiceDraftFields`, `EditableInvoiceField`, `InvoiceRowOverride`, `InvoiceOverrides`, `INVOICE_EDIT_VERSION` (1), and `MAX_OVERRIDE_BYTES` (1 MiB). Domain service callers pass `overrides?: unknown` on `InvoiceImportInput`; confirmation additionally requires `binding` and injected `{ gateway: () => ArcaGateway | Promise<ArcaGateway>, clock?: () => Date }`. HTTP constructs the gateway lazily only after validation/reconciliation establishes that new invoices need approval. Preview, rejected payloads and matched/repeated confirmations never construct it.

Both POST endpoints accept a single `file`, optional single `overrides` field and optional single `selection` field. Confirmation also requires a single `binding` and literal `confirmed=true`. Unknown or duplicate multipart fields are rejected. Original XLSX compressed size remains limited to 5 MiB; override JSON is bounded independently to 1 MiB. The body reader bounds the entire multipart stream, not just Content-Length.

```json
{
  "version": 1,
  "rows": [
    {
      "row": 3,
      "fields": {
        "date": "2026-11-03",
        "description": "Corrected actual service",
        "concept": "2",
        "serviceFrom": "2026-11-01",
        "serviceTo": "2026-11-03",
        "paymentDue": "2026-11-10"
      }
    }
  ]
}
```

`row` is the physical worksheet row (first sale = 3), never an array index, invoice UUID or arbitrary key. Only existing nonempty source rows may be patched. Entries require `row` and `fields`; missing, duplicate, fractional, header, blank and out-of-range row keys fail with 400. Unknown envelope, entry and field properties fail with 400. External reference is immutable and is not an override field. Rows omitted from the patch retain every original cell. Missing field keys retain original values; an explicit empty string clears a cell. An absent override envelope equals `{ "version": 1, "rows": [] }`.

Every draft has `row`, immutable `externalReference`, and these **string-valued** editable fields:

| Field | Label / validation |
| --- | --- |
| `date` | Fecha; real ISO calendar date, then canonical fiscal date window at approval. |
| `recipientMode` | Modo de destinatario; `consumer_final` or `identified`, never inferred. |
| `recipientName` | Nombre del destinatario; up to 200 characters, required when identified. |
| `recipientCuit` | CUIT del destinatario; valid CUIT when identified, empty for anonymous. |
| `description` | Descripción; actual nonblank item text, up to 500 characters. |
| `concept` | Concepto; `1`, `2`, `3` for products/services/mixed. |
| `quantity` | Cantidad; empty defaults to 1; positive decimal, at most 15 integer and 3 fractional digits. |
| `unitPrice`, `total` | Precio unitario / Total; decimal **pesos text**, not integer centavos. Positive, at most 2 decimal digits; exact multiplication required. |
| `taxRate` | Alícuota IVA; `10.5`, `21`, `27` for RI; empty for C invoices. |
| `serviceFrom`, `serviceTo`, `paymentDue` | Servicio desde / Servicio hasta / Vencimiento de pago; real ISO dates required for concepts 2/3, empty for products. Period ordered, payment due not before fiscal date. |

All patch strings except description/name are bounded to 100 characters. Drafts retain invalid extracted strings so the UI can correct them. Valid formatted Excel dates become ISO draft strings. Normalized `rows` retain integer-centavo totals and canonical field types; do not send normalized rows as override fields. All corrected cells go through the same canonical parser checks as original cells. Structural/security workbook rejection occurs before any correction and cannot be patched away. Confirmation rejects **all** writes if any included semantic or fiscal validation fails. Original workbook security/structure failures always block, regardless of exclusions.

Preview responses include `originalDrafts` and original valid `originalRows` for provenance, plus the canonicalized override envelope. Binding includes the edit protocol version, sorted patch, exact corrected normalized dataset/drafts, original file hash, complete trusted client configuration and environment. Changing any corrected value requires a new preview/binding. T5 must invalidate confirmation on every edit and guard against stale preview responses. Confirmation never trusts client-normalized values.

On persistence, `data` is the corrected validated dataset at revision 1. `original.originalDraft` retains all original extracted draft strings including invalid values. When original normalization succeeded, `original` retains that normalized row as well; otherwise its normalized compatibility fields mirror corrected data and **only `originalDraft` represents the original extraction**. `contentHash` retains the initial original normalized-content hash (or original-draft hash for semantically invalid originals); it is not overwritten by corrections. Receipt `fileHash` binds immutable original bytes. Approval source snapshots bind actual corrected data and revision, including detailed item and service dates. An unmodified valid original reupload matches the corrected sale without overwriting it; a subsequently changed correction for an existing reference conflicts. Invalid original files still require their correction envelope to pass validation again.

Confirmation returns `receipt`, `repeated`, `approvedCount`, `reviewedCount`, `hasReviewed`, `readyHref`, `reviewHref` and `batchHref`. Counts are for newly imported approvals or rows saved for review, and are zero on replay or all-matched import. When the batch has imported reviewed rows, `reviewHref` opens **Revisados**. The `readyHref` link opens the approved queue in homologation. The ready screen and Lotes retain their explicit individual/batch emission controls. Approval creates zero emission requests, zero scheduling events and zero issue calls.

Validation errors return `{ error, errors? }`. Semantic errors retain physical `row`, Excel-letter `column`, Spanish `header`, stable `code` and `message`. Fiscal approval failures return 422 with the failing physical row, `field: "approval"`, `header: "Aprobación fiscal"` and safe application-owned guidance. No provider error bodies are exposed. Invalid patch shape returns 400 with `Correcciones inválidas. Use filas físicas únicas y campos editables de la vista previa vigente.`; stale binding/conflicting sale returns 409. Invalid fiscal configuration, an out-of-window fiscal date or production-pilot rejection rolls back the receipt and its related rows. A later unresolved IVA verification leaves an identified invoice unapproved. No override broadens production admission.

### Explicit preview selection contract (T6 → T5)

`selection` is a separate multipart **JSON-text** field, not an additional key in `overrides` version 1:

```json
{ "version": 1, "excludedRows": [3, 5] }
```

Omission is equivalent to `{ "version": 1, "excludedRows": [] }` (include every original nonempty row). Numbers are physical source worksheet rows, never array indexes or invoice IDs. Only original nonempty rows may be excluded. Unknown keys, missing keys, nonnumeric/fractional/header/blank/out-of-range rows, duplicate rows, wrong versions and null fail with HTTP 400 and exactly `Selección inválida. Use filas físicas únicas de la vista previa vigente.`. Malformed JSON, non-text fields and JSON over 16 KiB fail identically. Duplicate or unknown multipart fields retain the existing 400 `Campos de importación inválidos.` response. Exclusions are sorted numerically; input order has no effect on binding.

Direct exports from `src/lib/invoice-import/contract.ts` are `InvoiceSelection`, `INVOICE_SELECTION_VERSION` (1) and `MAX_SELECTION_BYTES` (16384). `validateInvoiceSelection(value: unknown, sourceRows: number[]): InvoiceSelection` and `InvoiceSelectionError` are exported from `selection.ts`. Both `InvoiceParseInput` and `InvoiceImportInput` accept `selection?: unknown`; confirmation inherits it. No dependency, database schema or persisted-invoice mutation endpoint is added.

| Preview field | Meaning for the follow-up UI |
| --- | --- |
| `originalDrafts` | Every original nonempty physical source row, including excluded/invalid rows; immutable provenance. |
| `drafts` | Every original nonempty physical row after local overrides, including excluded rows, so the UI can restore them. |
| `rows` | Only included, semantically valid, nonduplicated normalized rows; service preview adds new/matched/conflict dispositions. Use these rows for selected totals, not `originalRows`. |
| `errors` | Included semantic errors, or original whole-workbook security/structure errors. Excluded invalid rows do not contribute semantic errors or duplicate-reference detection. |
| `selection`, `excludedCount` | Canonical envelope and count of explicitly excluded physical rows. Service preview always returns both, even for an empty/invalid selected dataset. |
| `originalRows` | Original normalized valid rows before overrides/selection; provenance only, never an approval dataset. Original duplicates can prevent rows appearing here. |

The pure parser can omit drafts/selection/count on early workbook security/structure failure; never enable confirmation when those errors exist. For an all-excluded valid workbook, preview succeeds with zero selected rows/errors, complete drafts, canonical selection and binding. Exact confirmation returns 422 with `{ "error": "Seleccione al menos una fila para importar. No se importó ninguna fila." }` **before entering a transaction**, constructing a gateway or writing a receipt. Other included semantic errors retain the existing 422 error contract.

The server binding includes canonical selection independently of normalized rows, including when there are no valid rows. Every cell edit or trash/restore action must invalidate confirmation. Revalidate with original file bytes, complete overrides and selection; confirm by resending that exact dataset and the returned binding. Omitted or changed exclusions against a subset binding return the existing 409 `El archivo, la empresa o la configuración cambió. Genere una nueva vista previa.` with no effects. The server performs preflight checks and recomputes under the existing client transaction lock; it does not trust client totals, dispositions or normalized rows.

Automatic approval in homologation covers included new consumer-final rows and verified identified recipients. Included matches remain unchanged and are never reapproved; included conflicts still block the entire transaction. Excluded invalid, duplicate, matched and conflicting rows cannot change stored invoices or trigger approval. A replay creates no additional invoice, approval audit, emission request or event. All-matched selections retain receipt/replay behavior. The file hash always covers original bytes; `original.originalDraft` always retains original extraction. Selection never rewrites provenance, overrides external references, broadens fiscal admission or triggers emission. Existing legacy Excel review mutation endpoints are not used for preview edits/trash.

## Required Excel migration

`0017_excel_invoice_sources.sql` adds `invoice_import_receipts`, `excel_invoice_rows`, `invoices.excel_row_id` and canonical service-date columns. It makes the OCR source FK nullable while retaining existing OCR records and adds an exactly-one-OCR-or-Excel constraint plus unique Excel invoice ownership. It does not backfill approvals or emission requests. Apply nothing automatically: migration application requires separate operator authorization. Missing-schema import responses use 503 `SETUP_REQUIRED` with explicit 0017 guidance; review/batch pages show preparation guidance.

## Verification boundary

Offline tests cover a 30-invoice mixed product/service lifecycle through authenticated public import/review/approval/request handlers, with fake-only execution, zero dispatch on approval and replay-safe single/batch issuance. Structural tests compare 0017 metadata with the schema and preserve seeded OCR records in isolated PGlite. Markup tests cover provenance and the absence of Excel image URLs; they are not browser interaction/layout proof. The T5 browser fixture (`scripts/verify-import-preview.mjs`) bundles the actual import form with Vite on loopback only, blocks non-loopback requests and mocks preview/confirmation HTTP with synthetic bytes. It checks desktop/mobile cell interaction, readonly rows, exclusions, exact multipart selection/corrections, pending guards, empty selection and replay. Screenshots are reported in tool-owned temporary paths; they are not committed. This UI evidence is not independent backend admission proof. T6's exhausted legacy-consumer differential proof and T4's missing independent probes remain recorded limitations under disposition L22; the overall delivery is partial, not fully verified. No real workbook, configured database or live ARCA issuance is used.
## Reintentar una solicitud de emisión

- **Programación pendiente:** volver a programar la misma solicitud y el mismo intento. No crear otra; el ID del evento se conserva.
- **En cola o en proceso:** actualizar el estado. No se reinicia ni se rota el intento por su antigüedad.
- **Pendiente de conciliación:** confirmar el resultado fiscal por la vía de consulta/recuperación antes de reenviar. No probar con otra solicitud, otro número ni otro entorno.
- **Reintento disponible:** conserva lote, entorno y comprobantes ya terminados. Un intento interrumpido con ítems sin resultado necesita primero la notificación terminal de Inngest, persistida en `failed_at`.

La migración `0019_emission_request_failed_attempt` agrega el marcador terminal. Las solicitudes antiguas sin entorno confirmado están bloqueadas; una solicitud programada sin resultado ni notificación terminal tampoco se desbloquea automáticamente (por ejemplo, si se perdió el estado de Inngest). En ese caso, revisar la ejecución original en el scheduler y escalar la recuperación: no editar la base ni forzar el reenvío. La entrega de la notificación tras un reinicio de Inngest debe verificarse en un entorno aislado antes de producción.
