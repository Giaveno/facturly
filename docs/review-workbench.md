# Receipt review workbench

## Explicit workflow

1. OCR must complete before fields can be edited. PENDING and FAILED OCR rows cannot be corrected or confirmed.
2. `POST /api/rows/:rowId/corrections` accepts `{ name, cuit, date, amount }`. `amount` is a positive safe integer in centavos; `date` is the receipt date, not the fiscal emission date.
3. Saving validates all four fields, preserves original OCR confidence, records changed-field manual provenance and before/after values in the audit log, and teaches the payer registry. It sets CORRECTED/PENDING, invalidating any old review confirmation.
4. `POST /api/invoices/:invoiceId/review` explicitly confirms complete, valid CONFIDENT/CORRECTED data and synchronizes the invoice amount. Reading the page never confirms review.
5. Approval has its own confirmation dialog. For an identified recipient, first use **Consultar condición del destinatario**. The dialog shows the recipient condition verified by Padrón, the local invoice class and the Ley 27.618 notice when applicable. The classification depends on the current emitter and recipient conditions. [ARCA invoice classes](https://www.arca.gob.ar/facturacion/regimen-general/comprobantes.asp)
6. Approved, emitting, emitted, failed-emission and rejected invoices are read-only. Rejection remains available before approval and requires a reason.

## Approval HTTP contract

`POST /api/invoices/:invoiceId/approve` now requires JSON:

```json
{
  "recipientCondition": "monotributista",
  "expected": {
    "rowId": "OCR row UUID",
    "name": "Displayed recipient name",
    "cuit": "Displayed valid recipient CUIT",
    "recipientMode": "identified",
    "taxRate": null,
    "date": "YYYY-MM-DD",
    "amount": 100,
    "issuerCuit": "Displayed issuer CUIT",
    "issuerName": "Displayed issuer name",
    "issuerCondition": "monotributista",
    "ptoVta": 1,
    "environment": "homologacion"
  }
}
```

For an identified recipient, send `{ "preview": true, "expected": … }` first. The same-origin authenticated preview verifies the persisted snapshot and returns only the verified IVA condition. Approval then compares the displayed condition to Padrón again. An unresolved or changed condition keeps approval blocked. Anonymous consumidor final uses its explicitly saved recipient mode and omits `recipientCondition`.

The snapshot is compared to current inputs inside the same source-row lock used by correction, confirmation, rejection and approval. Missing/invalid snapshots return 400; stale snapshots return 409 before gateway lookup and never enqueue emission. The environment label uses the same resolver as the actual gateway endpoint composition. Trusted internal service calls can omit the HTTP snapshot.

Approval holds the review transaction lock through the IVA lookup. This intentionally favors consistency over parallel editing latency. Unresolved-IVA audit entries are written after rollback so failed approval attempts remain visible.

## Explicit issuance environment

Invoice and batch issuance POSTs require `confirmedEnvironment` from the confirmation dialog (`homologacion` or `production`). A mismatch returns 409 without issuing or authorizing a retry in a different environment. The worker also checks the stored environment before processing, including on resume.

For a self-hosted rollout, quiesce issuance and stop all old issuance workers before applying migration 0018 and starting the updated web and worker. The migration does not constrain old binaries. Existing requests without stored confirmation remain visible but cannot issue or retry; consult their status and use the existing reconciliation paths for any already reserved documents. Do not backfill consent or delete those requests to release ownership.

## Image and drafts

`GET /api/rows/:rowId/image` requires the accountant session and resolves the private photo internally. It never accepts an object key or path. It validates stored keys, sniffs supported image bytes, and returns private/no-store, nosniff and same-origin resource policy headers. Missing, legacy or unavailable stored images have an honest unavailable state. The local storage adapter remains unsuitable for production/multi-instance deployment.

Drafts survive row/filter changes and client-route Back/Forward remounts in transient tab memory. Only IDs present in the authenticated read model are restored. Receipt data is not written to history.state, localStorage or sessionStorage. Deliberate link navigation asks before discarding; beforeunload guards hard navigation.

## Verification scope

Offline PGlite tests cover validation, readiness gates, stale/zero snapshots, correction-versus-approval ordering, audits, learning and image boundaries. Node React static-markup tests cover rendered states; they are NOT browser interaction, focus or responsive screenshot verification. The scoped CSS follows the ZIP queue/viewer/details proportions and 1120/760px breakpoints. DM Sans/Space Grotesk font stacks use local fallbacks unless font assets are provided.
