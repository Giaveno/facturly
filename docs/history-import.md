# Historial de comprobantes emitidos: contrato del parser

## Alcance

`src/lib/history-import/parser.ts` interpreta exclusivamente XLSX OOXML de **Mis Comprobantes Emitidos** de ARCA, para un cliente existente. Es una función pura: no consulta bases de datos, ARCA, archivos ni servicios de emisión. No convierte evidencia importada en comprobantes emitibles ni modifica el punto de venta configurado.

Incluye parsing, conciliación, almacenamiento dedicado y confirmación transaccional del lado servidor. Las pantallas y rutas de T5 autentican al contador antes de leer datos o recibir archivos; la aplicación conserva su modelo de contador único y clientes compartidos de ese espacio. Los servicios requieren autorización previa del llamador. No importar estos módulos desde componentes cliente.

## API pública

```ts
parseHistoryWorkbook(input: HistoryParseInput): ParsedHistoryFile
reconcileHistoryDocuments(
  documents: readonly NormalizedHistoryDocument[],
  known: readonly NormalizedHistoryDocument[]
): HistoryPreviewRow[]
```

Los tipos públicos están en `src/lib/history-import/contract.ts`:

- `HistoryParseInput`: bytes originales, `clientCuit` seleccionado y `coverage`.
- `DeclaredCoverage`: `from` y `to` ISO, inclusivos; `coverageDeclared` debe ser `true`. Esta declaración significa que la exportación incluye **todos los tipos emitidos y todos los puntos de venta** del intervalo, no solamente los visibles en el archivo.
- `NormalizedHistoryDocument`: clave fiscal, ambiente `produccion`, CUIT emisor, punto de venta, tipo, número, fecha ISO, moneda, total absoluto y firmado en centavos, cotización decimal exacta y código de autorización observado o `null`.
- `ParsedHistoryFile`: SHA-256 de los bytes, CUIT emisor, declaración, documentos y totales mensuales por moneda.
- `HistoryPreviewRow`: documento con estado `new`, `matched` o `conflict`.
- `HistoryImportError`: `code` estable y `row` opcional (fila Excel, desde 1). `message` es el código o `CODE: row N`; no incluye valores del receptor ni contenido del archivo.

**El preview no autoriza escrituras.** Al confirmar, el servidor debe volver a parsear los bytes originales con el CUIT del cliente autorizado y la declaración validada; luego debe conciliar contra evidencia actual y persistir transaccionalmente. No confiar en documentos, estados, totales o claves enviados por el navegador. El hash es identidad del archivo, no autorización ni idempotencia fiscal.

## Formato admitido

Una sola hoja. Primera fila: `Mis Comprobantes Emitidos - CUIT 20123456786` (CUIT sintético ilustrativo). Segunda fila: 28 encabezados. Las primeras 11 columnas deben ser, en orden:

`Fecha`, `Tipo`, `Punto de Venta`, `Número Desde`, `Número Hasta`, `Cód. Autorización`, `Tipo Doc. Receptor`, `Nro. Doc. Receptor`, `Denominación Receptor`, `Tipo Cambio`, `Moneda`.

La columna 28 debe ser `Imp. Total`. Los 16 encabezados intermedios deben ser texto no vacío; sus desgloses impositivos no se usan para el dashboard. Los campos IVA vacíos de comprobantes C son válidos. No se conservan nombre, documento ni otros datos del receptor.

- Tipos soportados: facturas A/B/C (`1`, `6`, `11`), notas de débito A/B/C (`2`, `7`, `12`) y notas de crédito A/B/C (`3`, `8`, `13`). Se admite número, cadena numérica o etiqueta exacta como `11 - Factura C`, `2 - Nota de Débito A`, `13 - Nota de Crédito C`. Otros tipos o etiquetas se rechazan explícitamente.
- Punto de venta: 1–99999. Número: 1–99999999. Desde y hasta deben coincidir: no se expanden rangos en hechos inventados.
- Fechas: texto `DD/MM/YYYY` con validación de calendario, o serial Excel entero con formato de fecha explícito. Respeta el sistema 1900/1904 del libro; rechaza el inexistente 29/02/1900 y seriales sin formato de fecha. Todas las fechas deben pertenecer al intervalo declarado.
- Monedas soportadas: `PES`, `DOL`; `$` se interpreta explícitamente como `PES`. No hay conversión de monedas. Cotización positiva, hasta 9 dígitos enteros y 10 decimales, sin notación científica. Para PES debe ser 1.
- Importes positivos o cero, decimales simples con hasta dos decimales, sin separadores de miles, comas, exponentes ni signos. Se usa el helper compartido de centavos, sin redondear. Los valores numéricos Excel deben ser menores que 10 billones (10^13) para evitar ambigüedad de centavos por precisión; para importes mayores sólo se admite texto decimal exacto, siempre dentro de enteros seguros en centavos.
- Código de autorización: cadena de 1–32 dígitos conservando ceros iniciales, entero positivo seguro de Excel o vacío (`null`). No se genera CAE ni vencimiento.

## Identidad, conciliación y totales

Clave: `produccion:CUIT:PV:TIPO:NUMERO`. Dos filas con la misma identidad en un archivo se rechazan con `DUPLICATE_IDENTITY`; si difieren en evidencia o autorización se usa `CONFLICTING_IDENTITY`. No se omiten filas desconocidas ni se sobrescriben conflictos.

La conciliación recibe exclusivamente evidencia previamente normalizada y confiable. Compara identidad, fecha, moneda, importe y cotización. La ausencia de código de autorización en evidencia local no crea por sí sola un conflicto. Si varias evidencias conocidas comparten identidad, todas deben coincidir para marcar `matched`.

Las notas de crédito restan; facturas y notas de débito suman. Cada mes y moneda tienen un contador y un total firmado, con comprobación de enteros seguros en cada suma. No se mezclan PES y DOL. Un archivo sin documentos conserva su declaración y devuelve listas vacías: no inventa facturas ni meses monetarios. La capa de lectura debe distinguir intervalo declarado sin actividad de meses sin cobertura conocida.

## Límites y errores

Antes de invocar XLSX se inspecciona el directorio central ZIP, su correspondencia con encabezados locales y los límites de cada entrada. Se descomprime con límite explícito y se comprueba tamaño real y CRC. Límites: 5 MiB comprimidos, 25 MiB descomprimidos agregados, 128 entradas, 20000 filas de datos más título/encabezados y 28 columnas. Los límites se verifican tanto sobre XML/dimensiones como sobre celdas leídas; no se usa `sheetRows` como truncado silencioso.

Sólo se admiten entradas OOXML conocidas, compresión almacenada/deflate y nombres seguros. Se rechazan archivos cifrados, multidisco, ZIP64, comentarios finales, descriptores de datos, prefijos/anexos, entradas repetidas o desordenadas, macros, enlaces externos, partes no soportadas, declaraciones DTD/entidades y fórmulas. El formato es deliberadamente conservador: otros generadores XLSX pueden requerir reexportar desde ARCA.

Códigos públicos: `INVALID_COVERAGE`, `INVALID_CUIT`, `ISSUER_MISMATCH`, `UNSUPPORTED_FORMAT`, `UNSAFE_ZIP`, `FILE_LIMIT`, `SHEET_LIMIT`, `INVALID_HEADERS`, `FORMULA`, `INVALID_DATE`, `DATE_OUT_OF_RANGE`, `INVALID_NUMBER`, `INVALID_AMOUNT`, `INVALID_RATE`, `UNSUPPORTED_TYPE`, `UNSUPPORTED_CURRENCY`, `NUMBER_RANGE`, `DUPLICATE_IDENTITY`, `CONFLICTING_IDENTITY`, `TOTAL_OVERFLOW`.

## Persistencia y servicios del servidor (T3)

`src/lib/history-import/service.ts` recibe un `Db` inyectado; no abre conexiones ni carga la base configurada:

```ts
previewHistoryImport(db, { clientId, bytes, coverage, expectedFileHash? })
confirmHistoryImport(db, { clientId, bytes, coverage, expectedFileHash? })
listHistoryImports(db, clientId)
listHistoryImportObservations(db, clientId, receiptId)
```

Ambas operaciones cargan el cliente exacto y vuelven a ejecutar `parseHistoryWorkbook` sobre los bytes originales y su CUIT actual. El preview no escribe; devuelve el archivo normalizado, `rows` y `counts` (`new`, `matched`, `conflict`). La confirmación devuelve `{ receipt, repeated }`. Un hash esperado distinto produce `FILE_HASH_MISMATCH`; un cliente inexistente produce `CLIENT_NOT_FOUND`. Los errores no incluyen contenido del archivo. El navegador nunca puede enviar documentos normalizados como sustituto de los bytes.

La confirmación usa una transacción PostgreSQL `READ COMMITTED` y `SELECT FOR UPDATE` sobre el cliente, antes de parsear/conciliar. Dos confirmaciones del mismo cliente se serializan, incluso desde procesos distintos; no hay mutex en memoria. Los conflictos de identidad abortan **toda** la transacción con `CONFLICTING_IDENTITY`, incluidos recibo, observaciones y cobertura. Una identidad global ya vinculada a otro cliente también aborta: cambiar un CUIT no transfiere evidencia. La restricción única fiscal en base de datos es una segunda barrera. No se modifican contadores de emisión ni el punto de venta.

La migración manual `drizzle/0015_history_imports.sql` agrega solamente:

- `history_import_receipts`: hash SHA-256, cliente, CUIT inmutable, intervalo inclusivo declarado para todos los tipos/PV, fecha de confirmación y contadores de documentos nuevos/coincidentes. Archivo idéntico + cliente + CUIT + intervalo + declaración devuelve el mismo recibo con `repeated: true`, sin incrementar nada. Ampliar el intervalo crea otro recibo aunque no agregue documentos.
- `history_fiscal_evidence`: hechos fiscales de producción, únicos por ambiente/CUIT/PV/tipo/número, fecha, moneda, centavos absolutos seguros y cotización exacta. Se guarda cada identidad observada aunque ya coincida con evidencia local.
- `history_import_observations`: vínculo de **cada** documento del archivo con su recibo y evidencia, más código de autorización observado. Así un match local sigue teniendo procedencia XLSX y un solapamiento conserva ambas observaciones sin duplicar el hecho.

Las tres tablas rechazan UPDATE/DELETE mediante triggers. No almacenan el archivo, nombre de archivo, destinatarios ni credenciales. Los recibos son el historial mínimo/auditoría de confirmación; no se escribe en el audit log de emisión. Los contadores describen la conciliación al confirmar y no cambian retrospectivamente. Un intervalo vacío confirmado es cobertura observada sin actividad; fuera de los intervalos declarados la cobertura sigue siendo desconocida. No hay tabla de totales mutable ni suma entre monedas.

Aplicar la migración corresponde al operador en una entrega futura. Si falta, el servicio propaga el error de base de datos y no escribe en tablas alternativas. Esta tarea sólo aplica migraciones mediante el helper existente `createTestDb` en PGlite en memoria.

## Contrato de evidencia compartida para T4

`src/lib/history-import/evidence.ts` expone `loadHistoryEvidence(db, clientId)` y `readHistoryEvidence(db, clientId)`; las tablas dedicadas se exportan desde `src/lib/db/schema.ts`.

- `loadHistoryEvidence` devuelve todas las observaciones fiscales normalizadas, sin deduplicar, para que el preview detecte cualquier conflicto local-local/importado-local.
- `readHistoryEvidence` devuelve una sola entrada por clave fiscal, ordenada por clave. Si existen valores incompatibles para una misma identidad, falla con `CONFLICTING_IDENTITY` en vez de elegir uno arbitrariamente. El dashboard muestra este conflicto, no suma ambas versiones.
- `readHistoryEvidenceBatch(db, clientIds)` usa las mismas proyecciones, normalización y conciliación para varios clientes. Devuelve un `Map` de snapshots con documentos únicos, claves de procedencia local/importada, actualización local y advertencia por cliente. Un conflicto o evidencia inválida vacía los documentos de ese snapshot y deja la advertencia explícita; no invalida a los demás clientes.
- Todas las lecturas compartidas seleccionan únicamente campos fiscales necesarios. No cargan destinatarios, nombres/documentos de receptores, campos OCR, archivos ni credenciales.
- La evidencia moderna exige `comprobantes.estado = aprobado`, `ambiente = produccion`, CAE no vacío y número; su emisor debe coincidir con el cliente. El contrato de emisión moderno actual es PES/cotización 1 (no tiene columna de moneda).
- La evidencia legacy exige `issued_invoices.environment = production`, CAE no vacío e invoice `EMITTED`, vinculada al cliente y con CUIT emisor coincidente. Fecha, moneda y cotización provienen de la invoice; importe e identidad provienen de la reserva fiscal autorizada. No se infiere identidad desde receptor, PV configurado ni CUIT actual como sustituto del snapshot.
- Se normalizan `production`/`produccion`, CUIT con separadores y cotizaciones decimales. Reservas, ambiente desconocido, homologación, rechazos, estados inciertos o emisiones incompletas no se cuentan. Evidencia autorizada con valores monetarios/identidad inválidos falla con `INVALID_LOCAL_EVIDENCE`; no se redondea ni se interpreta como cero.
- La evidencia importada siempre conserva su CUIT original aunque después se edite el cliente. Las fuentes locales también usan sus snapshots, nunca se reasignan al nuevo CUIT. La lectura local exige coincidencia con el CUIT actual; un snapshot local de otro emisor no se atribuye a ese cliente.
- Los códigos de autorización observados en cada XLSX se leen con `listHistoryImportObservations`; la lectura fiscal deduplicada no elige un código XLSX como autorización de emisión. T4 puede unir los IDs de evidencia con observaciones/recibos para mostrar fuentes y fechas, sin volver a contar documentos.

Las notas de crédito restan al leer (`signedTotalCentavos`), los débitos suman y PES/DOL permanecen separados. T4 debe usar sumas seguras al agregar archivos/meses; la validación del parser cubre el total de un archivo, no garantiza que una suma arbitraria de muchos archivos no desborde.

El bloqueo serializa importaciones, no reemplaza el protocolo de emisión existente ni impide que se agregue evidencia local después. Una incompatibilidad posterior se detecta en la lectura unificada. No se agrega lógica a módulos de emisión.

## Read model de dashboards (T4)

API del servidor en `src/lib/dashboard/service.ts`, con `Db` inyectado y sin conexión global ni llamadas a proveedores:

```ts
getClientDashboard(db, clientId, asOf?)
getPortfolioDashboard(db, asOf?)
```

El llamador debe autenticar y autorizar el acceso antes de consultar. No importar estos módulos en componentes cliente. Ambos métodos son exclusivamente de lectura: no aplican migraciones, no importan archivos, no actualizan contadores ni consultan automáticamente Constancia/ARCA. El perfil fiscal puede consultarse por separado mediante la API autenticada existente; este modelo no inventa ni persiste categoría o actividades.

`asOf` admite una fecha ISO estricta o un `Date` (instante). Omitirlo usa el instante actual. Los instantes se convierten a fecha en `America/Argentina/Buenos_Aires`; a las 02:59:59 UTC todavía corresponde el día argentino anterior. La fecha ISO es una fecha civil, sin conversión de zona. Una fecha inválida devuelve `invalid-as-of`.

**Ventanas inclusivas:** `currentMonth` abarca desde el día 1 del mes de `asOf` hasta `asOf`, ambos incluidos. `rolling12` abarca doce meses calendario: desde el día 1 de once meses antes hasta `asOf`, ambos incluidos. Ejemplo: `asOf = 2024-02-29` significa `2023-03-01` a `2024-02-29`, no desde el 28 de febrero anterior. `months` contiene esos doce meses en orden ascendente, con el último recortado a `asOf`. Ninguna métrica incluye comprobantes futuros respecto del corte. La ventana no es una regla legal de recategorización ni una conversión monetaria.

Cada período contiene `from`, `to`, `documentCount`, `lastDocumentDate`, `totals`, `coverage`, `covered` y `uncovered`. El contador incluye facturas, créditos y débitos únicos; la última fecha corresponde al último comprobante de cualquiera de esos tipos dentro del período (no a su confirmación/importación). Los créditos restan, los débitos y facturas suman. `totals` separa PES/DOL, sin conversión ni total general entre monedas. Las sumas usan enteros arbitrarios internamente y sólo publican centavos enteros seguros; un resultado no representable produce `TOTAL_OVERFLOW`, nunca redondeo.

La cobertura sólo procede de recibos cuyo `coverageDeclared` afirma **todos los tipos y puntos de venta** para el CUIT del cliente. Se unen intervalos superpuestos y días adyacentes; se recortan a cada período. `covered` lista la unión conocida y `uncovered` todos los huecos inclusivos:

- `full`: no queda ningún día desconocido del período. Un mes sin comprobantes devuelve cero por moneda observada en la ventana; si no hay monedas observadas, devuelve PES cero como presentación local predeterminada, no como prueba de actividad en otra moneda.
- `partial`: hay días declarados y huecos. Los importes son sólo evidencia observada, nunca un total certificado del período.
- `unknown`: no hay días declarados. Las emisiones locales no prueban cobertura, aunque sí se muestran sus importes observados. Un período sin documentos ni cobertura tiene contador observado cero y `totals: []`, no un cero certificado.

Una cobertura completa del mes actual sólo exige llegar a `asOf`, no hasta el fin de mes futuro. Un archivo vacío confirmado puede cubrir días; no crea hechos monetarios. Los estados parciales/desconocidos deben permanecer visibles en la UI junto a los importes.

`ClientDashboardResult` discrimina `ready`, `client-not-found`, `invalid-as-of`, `setup-required` y `unavailable`. Un ID inválido/inexistente no expone errores SQL. Tablas/columnas faltantes devuelven `setup-required`; otros errores de base devuelven `unavailable`. No se devuelven mensajes crudos ni se escribe como fallback.

En `ready`, `metrics: null` y `warnings` hacen explícita la indisponibilidad por `CONFLICTING_IDENTITY`, `INVALID_LOCAL_EVIDENCE`, `TOTAL_OVERFLOW` o `ISSUER_CHANGED`. No reemplazar esas métricas por cero. Un CUIT editado no reasigna evidencia/recibos inmutables del emisor anterior. Los recibos siguen visibles para diagnóstico; su intervalo no certifica el CUIT nuevo. `sources` también es `null` si las métricas no pueden publicarse.

`imports` resume cada recibo en orden de confirmación descendente, con ID, CUIT, intervalo, declaración, contadores originales y `createdAt` ISO. No devuelve hash, archivos ni códigos de autorización. `sources.localDocuments`, `importedDocuments` y `bothDocuments` cuentan identidades históricas únicas hasta `asOf` (sin límite inferior de doce meses); local e importado pueden superponerse y **no se deben sumar**. `localUpdatedAt` es el máximo `updatedAt` moderno/`createdAt` de reserva legacy elegible; `lastImportedAt` es la última confirmación. Son metadatos de lectura actuales, no una reconstrucción histórica del estado de la base a la fecha `asOf`.

El resultado siempre contiene `threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" }`: no hay tope ni saldo restante inventado. La UI muestra “Escalas oficiales no configuradas” hasta disponer de datos oficiales con vigencia y procedencia.

La cartera devuelve filas por cliente ordenadas por razón social/ID, sin sumar monedas ni clientes. Consulta fuentes/recibos por lotes de hasta 200 clientes: una consulta inicial de clientes y cinco por lote, no una lectura por cliente. Los conflictos fiscales afectan sólo su fila; la indisponibilidad del esquema/base afecta la respuesta completa. Cada llamada usa una transacción `REPEATABLE READ`, `READ ONLY`: evidencia y cobertura se leen desde el mismo snapshot para no certificar intervalos de una importación concurrente sin sus documentos. Una confirmación posterior al inicio de ese snapshot aparece en la siguiente carga. No se reconstruye una auditoría histórica del estado de la base a `asOf`.

Los tipos `ClientDashboardResult`, `PortfolioDashboardResult`, `ClientDashboard`, `DashboardMetrics`, `DashboardPeriod`, `CoverageStatus` y `DashboardWarning` están exportados desde sus archivos directos (`service.ts` y `aggregate.ts`) para T5; no hay barrel. `aggregateDashboard` es la función pura de agregación: requiere documentos ya canónicos/deduplicados y sólo intervalos declarados validados. La entrada desde base siempre pasa por `readHistoryEvidenceBatch`.

## Pantallas y flujo web (T5)

- `/` sigue siendo la carga OCR; no se cambia el registro ni la emisión de clientes.
- `/dashboard` muestra la cartera por cliente y moneda, con enlaces al detalle y a su importación.
- `/clients/[id]` muestra mes actual, doce meses calendario, cantidades, última fecha, gráfico SVG accesible y tabla mensual, cobertura conocida y huecos, procedencia e historial de recibos. Las emisiones locales no certifican cobertura. Los conflictos dejan métricas indisponibles, no ceros.
- Hay estados explícitos de carga, indisponibilidad y preparación pendiente. Si faltan tablas, el operador debe revisar `drizzle/0015_history_imports.sql` y aplicarla sólo en una entrega autorizada. **Las pantallas no ejecutan migraciones ni crean tablas alternativas. Esta unidad no aplicó la migración a la base configurada.**

Para importar, abrir el detalle del cliente, seleccionar **un XLSX de Mis Comprobantes Emitidos** de su CUIT en producción y declarar fechas inclusivas. Marcar “Incluye todos los tipos y puntos de venta del período” sólo si la exportación realmente cumple esa condición, incluso en intervalos vacíos. Presionar **1. Previsualizar sin guardar**, revisar los nuevos/coincidentes/conflictos y totales mensuales, luego **2. Confirmar importación**. Cambiar archivo, fechas o declaración descarta la vista previa. Los conflictos deshabilitan la confirmación; nunca se sobrescribe evidencia. Los campos se bloquean durante la confirmación para evitar cambiar una solicitud en curso.

El navegador conserva el `File` original sólo en memoria y vuelve a enviarlo al confirmar. Tras confirmar recarga el read model. Si se pierde la conexión durante la confirmación, revisar el historial antes de reintentar: el recibo es idempotente. No se conserva el XLSX en el servidor ni se muestran datos de receptores.

La actualización de categoría y actividades requiere pulsar **Actualizar categoría y actividades**. Reutiliza `POST /api/padron/lookup`, el fingerprint público obtenido en el servidor por `getCredentialInfo` y el componente de resultado existente. No se expone certificado ni clave. Se informa el ambiente real configurado (producción u homologación); homologación no acredita situación fiscal real. No se llama al proveedor al renderizar. La ausencia o falla del perfil **no impide importar Excel** y no genera categorías, actividades o topes ficticios.

### Rutas autenticadas

`POST /api/clients/[id]/history-import/preview` y `POST /api/clients/[id]/history-import/confirm` exigen Origin presente y permitido, sesión de contador y UUID válido antes de acceder a DB o leer el cuerpo. Aceptan exclusivamente multipart con `file`, `from`, `to`, `coverageDeclared=true` y opcional `expectedFileHash`. Confirm exige además `confirm=true` y el `expectedFileHash` recibido en el preview. No aceptan ambiente, documentos, importes o estados del cliente.

La recepción completa tiene límite de 5 MiB + 16 KiB de envoltura multipart y 5 segundos; el archivo tiene límite de 5 MiB. No se usa el nombre como ruta ni se guarda en disco. Se verifica tipo y firma ZIP antes del servicio; el parser vuelve a verificar OOXML/ZIP, CUIT, fechas e identidades. Ambos servicios parsean bytes originales; confirm concilia dentro de su transacción contra la evidencia actual.

Preview devuelve sólo `fileHash`, `counts`, `monthTotals` y filas con PV/tipo/número, fecha, moneda, importe neto y estado (sin CAE ni receptor). No escribe. Confirm devuelve `receiptId`, `repeated`, `documentCount`, `newCount` y `matchedCount`, incluso al repetir una importación idéntica. Los conflictos abortan toda la operación.

Respuestas: `200` éxito, `400` validación/multipart/tiempo de recepción, `401` sesión requerida, `403` origen rechazado, `404` cliente inexistente, `409` conflicto o hash distinto, `413` límite de archivo/cuerpo, `503` esquema pendiente (`SETUP_REQUIRED`) u otra indisponibilidad (`UNAVAILABLE`). Los errores contienen códigos acotados y mensajes seguros, nunca SQL, excepciones crudas o datos de receptores. Las respuestas usan `Cache-Control: no-store`.

`GET /api/clients/[id]/dashboard` exige sesión, valida UUID y rechaza Origin ajeno cuando está presente. Devuelve el contrato del read model; esquema pendiente e indisponibilidad son `503`, cliente inexistente `404`. La lectura no consulta ARCA ni modifica datos.

## Verificación offline

```sh
pnpm exec vitest run --config vitest.offline.config.ts src/lib/history-import/http.test.ts 'src/app/api/clients/[id]/dashboard/route.test.ts' 'src/app/(app)/clients/[id]/import-workflow.test.ts' 'src/app/(app)/dashboard/presentation.test.ts' 'src/app/(app)/dashboard/navigation.test.ts'
pnpm exec vitest run --config vitest.offline.config.ts src/lib/history-import/parser.test.ts
pnpm exec vitest run --config vitest.offline.config.ts src/lib/history-import/service.test.ts src/lib/history-import/evidence.test.ts src/lib/history-import/parser.test.ts src/lib/db/schema.test.ts src/lib/db/comprobantes-schema.test.ts
pnpm exec vitest run --config vitest.offline.config.ts src/lib/dashboard/service.test.ts src/lib/dashboard/aggregate.test.ts src/lib/history-import/evidence.test.ts src/lib/history-import/service.test.ts src/lib/history-import/parser.test.ts
pnpm typecheck --incremental false
```

Los fixtures son sintéticos y viven sólo en memoria. La referencia de nueve comprobantes suma 254650000 centavos; ocho son nuevos y uno coincide con evidencia existente de 3000000 centavos. Ninguna prueba requiere el Excel real, credenciales ni una base configurada.
