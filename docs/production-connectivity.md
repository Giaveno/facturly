# Production connectivity diagnostic

This separate diagnostic checks production certificate authentication and the represented company's point-of-sale access. It never issues an invoice. Obtain explicit approval before a live run.

## Invocation

Provide your own values; no identity or credential path is inferred:

```sh
pnpm arca:production-connectivity --help
pnpm arca:production-connectivity --environment production --certificate <path> --private-key <path> --represented-cuit <11-digits> --point-of-sale <1-99999>
```

The represented CUIT must have a valid Mod-11 check digit and exactly 11 digits without separators. The certificate owner's CUIT may differ: ARCA must authorize representation. Make `DATABASE_URL` available in the process environment. There is no automatic `.env` loading. Do not paste credentials, configuration values, or raw responses into logs or chat.

## Boundaries and side effects

Invalid, duplicate, unknown, or missing arguments are rejected before secret reads, cache access, or network calls. A missing `DATABASE_URL` fails before certificate reads. Certificate/key match and validity dates are checked locally before cache/network access.

Endpoints are fixed to production, independently of `ARCA_ENV` and emission settings. Homologación access does not establish production access. Do not change emission settings: the production issuance block remains in place.

The only SOAP operations are production WSAA `loginCms` and WSFE `FEParamGetPtosVenta`. Requests use bounded response reads and deadlines, reject redirects, and have no forced login, retries, or cache eviction. A valid cached ticket avoids login. Cold/renewing authentication uses the existing certificate-fingerprint + production-WSAA + service cache identity and renewal policy. It may persist or renew a technical ticket in database `ta_cache`; canonical cache persistence failure does not discard an acquired ticket. No plaintext ticket files are created.

No stored credentials, encryption configuration, clients, batches, invoices, or numbering are changed. No recipient Padrón permission or full fiscal readiness is proven. An available CAE point is not authorization to issue.

## Output and exit codes

Help exits 0 without runtime resources. Results contain fixed messages and bounded fields for the requested point only: no full point list, certificate metadata, CUITs, paths, tickets, raw XML, or reflected error text. There is no debug/raw mode.

| Exit | Output |
| --- | --- |
| 0 | stdout: `Production connectivity: configured point of sale available for CAE.` |
| 2 | stderr: `Invalid arguments. Use --help.` or `DATABASE_URL is required.` |
| 3 | stderr: `Local certificate validation failed.` or `Authentication or representation failed.` |
| 4 | stderr: `Production connectivity failed at wsaa.` or `Production connectivity failed at wsfe.`; unexpected CLI failures: `Diagnostic failed.` |
| 5 | stderr: `Production connectivity: configured point of sale not_returned.` or `Production connectivity: configured point of sale not_available_cae.` |

The first result line, exit codes, and stream selection are unchanged. When a selected point is returned, append these details in this exact order (every line ends with a newline):

```text
Emission type: CAE
Blocked: no
Deregistration date: none
FchBaja marker: absent
Emission code: CAE
EmisionTipo present: yes
EmisionTipo type: string
EmisionTipo length: 3
EmisionTipo value: "CAE"
```

- `Emission type`: `CAE`, `CAEA`, or `unknown` (unchanged normalized classification).
- `Blocked`: `yes` (ARCA `S`), `no` (ARCA `N`), or `unknown`.
- `Deregistration date`: validated `YYYY-MM-DD`, `none` only for an absent/empty field, or `unknown`.
- `FchBaja marker`: `absent`, `empty`, `NULL`, `zero sentinel` (exactly `00000000`), `date` (valid date), or `unknown`.
- `Emission code`: existing compatibility observation, 1–16 uppercase ASCII letters/digits after trimming outer whitespace, otherwise `unknown`. This does not enable CAEM or change normalized emission type.
- `EmisionTipo present`: `yes` or `no`.
- `EmisionTipo type`: `missing`, `string`, `object`, `array`, `number`, `boolean`, or `null`. XML scalar parsing is disabled: textual `NULL`, `123`, and `true` remain strings. Nested/repeated elements are objects/arrays.
- `EmisionTipo length`: string length in JavaScript UTF-16 code units before escaping; otherwise literal `omitted`.
- `EmisionTipo value`: quoted JSON string only for length 0–32 UTF-16 code units inclusive; otherwise literal `omitted`, never truncated. Empty is `""`. Spaces/case are preserved without trimming or normalization. JSON escaping plus `\uXXXX` for non-ASCII code units keeps every field on exactly one ASCII-only line, including newline, ESC, DEL, Unicode, U+2028/U+2029. A newline prints as `\n`, not a line break.

Missing/null/nested/repeated fields disclose only presence/type; length/value are `omitted`. Strings of 32 UTF-16 code units are shown; 33-code-unit strings report length `33` and value `omitted`. This narrowly authorized observation may print **any** selected field string up to 32 UTF-16 code units, including an unexpected secret-like short string: it cannot distinguish a secret sentinel from legitimate field data. It never observes authentication fields, keys, tokens, other points, or errors.

All observations use the same bounded response and selected `Nro`, without another request. The shared parser accepts literal `NULL` as no deregistration date; the zero sentinel remains unavailable. CAE + `N` + `NULL` exits 0 on stdout exactly:

```text
Production connectivity: configured point of sale available for CAE.
Emission type: CAE
Blocked: no
Deregistration date: unknown
FchBaja marker: NULL
Emission code: CAE
EmisionTipo present: yes
EmisionTipo type: string
EmisionTipo length: 3
EmisionTipo value: "CAE"
```

The detail observer still prints `Deregistration date: unknown` for literal `NULL`; `FchBaja marker: NULL` preserves the raw marker. Availability follows the shared parser, not this presentation field. `CAE - Monotributo` is also normalized to CAE by that parser.

CAEM + `N` + `NULL` exits 5: emission type is `unknown`, emission code is `CAEM`, and the final field lines report `yes`, `string`, `4`, and `"CAEM"`. Neither CAEM nor the zero sentinel enables a point.

If the requested point is absent, exit 5 stderr is exactly (no invented observation):

```text
Production connectivity: configured point of sale not_returned.
Point details: unavailable
```

Failures with exits 2–4 do not append details. The other stream is always empty. Only an active, unblocked, returned CAE point exits successfully. Review delegation and point configuration through authorized channels rather than testing with a live invoice.
