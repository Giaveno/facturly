# Facturly · Checklist de salida a producción

**14/12/2026 · Solo consultas. Mantener la facturación desactivada.**
La instalación local permite consultar Padrón y previsualizar Excel. La base configurada es de prueba. Falta validar el puesto definitivo y el alcance fiscal. El piloto por lote A/B/C está desactivado por defecto. La preparación, la aprobación y la autorización para emitir son pasos separados.

Para revisar los certificados locales, ejecutar **node scripts/vencimiento-arca.mjs** desde la raíz del proyecto. El control avisa cuando faltan 30 días o menos. Solo revisa las fechas de los archivos .crt y .cer en facturly-arca.

## 1. Controles ya realizados

- [x] La copia local arrancó en 127.0.0.1:3000 con ARCA_ENV=production y EMISSIONS_ENABLED=false. El certificado coincide con la clave y está vigente hasta el 31/10/2028. Se conservaron las credenciales de homologación.
- [x] El inicio de sesión respondió 200. La confirmación de importación e Inngest devolvieron 403 por el bloqueo de solo consulta. La vista previa sin sesión devolvió 401. Estas pruebas no consultaron a ARCA.
- [x] Se verificaron en pruebas aisladas el entorno visible, el bloqueo de emisión, las restricciones del piloto y el procesamiento de puntos de venta. Pasaron 114 pruebas específicas en seis archivos.
- [x] Se comprobó la recuperación en tablas temporales de la base de prueba, con reversión al terminar. El [ensayo sin Docker](inngest-local-rehearsal.md) detuvo Inngest tras 250 de 500 ventas simuladas y completó la selección sin duplicados. En otro ensayo se recuperó por consulta el CAE simulado cuya respuesta se perdió.

### Verificación posterior al merge dce4a10

- [x] **Descarga de lote.** La ruta entregó 500 PDFs sintéticos con nombres distintos. Se comprobó el encabezado de cada archivo y se abrieron el primero y el último. Las pruebas de interfaz verificaron la visibilidad del botón, el estado de carga, el doble clic y los errores.
- [x] **Reimportación.** El mismo Excel con otro nombre conservó el recibo original y no creó ventas. Se verificaron también referencias repetidas, filas reordenadas y referencias con cambios incompatibles.
- [x] **Conciliación de importes.** Tras excluir una fila, las ventas incluidas sumaron $352,49. El lote nuevo tuvo dos ventas por $231,49 ($199,99 netos y $31,50 de IVA). Los $121,00 registrados previamente quedaron fuera del nuevo lote. La prueba verificó que no se solicitó emisión.

## 2. Antes del primer comprobante real

Completar estos controles sobre la misma versión candidata. Registrar fecha, responsable y evidencia sin datos personales ni secretos.

- [ ] **Versión final.** Registrar la revisión candidata con las correcciones posteriores al merge. Pasar TypeScript, lint, pruebas offline completas y build en una copia aislada.
- [ ] **Puesto y acceso.** Comprobar que el inicio de sesión, los permisos y el cierre de sesión funcionen. Verificar en la barra ARCA Producción y Facturación desactivada. Confirmar el mismo entorno y la pausa en cada proceso que pueda emitir.
- [ ] **Base definitiva.** Identificar la base operativa y separarla de los ensayos. Verificar migraciones, restricciones de duplicados y auditoría. Restaurar un respaldo en una base aislada y cotejar solicitudes, intentos, reservas y CAE.
- [ ] **ARCA sin emitir.** Validar con el responsable el CUIT emisor, la representación, la conexión a WSFE y el punto de venta habilitado para CAE. Contrastar el último número autorizado por tipo con los registros locales. [Diagnóstico de consulta](production-connectivity.md).
- [ ] **Flujo contable en el puesto definitivo.** Repetir desde el navegador con datos sintéticos las pruebas de CUIT repetido, IVA sin verificar, filas duplicadas, exclusiones e importación repetida. Conciliar cantidad, neto, IVA y total con el Excel. Comprobar que importar y aprobar generen cero envíos.
- [x] **Etapa 5 en entorno aislado (15/12/2026).** Se probaron dos cortes con 500 ventas sintéticas de $100 cada una. Tras perder la respuesta 250, la app bloqueó el reintento sin conexión y recuperó el CAE simulado por consulta. En el segundo ensayo, se reiniciaron Inngest, el servidor HTTP de prueba y PGlite tras 250 resultados. La recuperación por API dejó las otras 250 pendientes hasta el reintento explícito. Cada ensayo terminó con 500 resultados únicos en 500 envíos simulados. [Cómo repetirlos](inngest-local-rehearsal.md#etapa-5--dos-cortes-con-500-ventas).
- [ ] **Puesto definitivo.** Con el proveedor simulado, reiniciar Windows y comprobar que la web y el procesador arranquen y se registren. Recuperar desde Lotes en el navegador y verificar 500 resultados únicos en 500 envíos simulados.
- [ ] **Piloto individual.** Confirmar que el caso elegido sea compatible con el código actual. Solo admite un comprobante seleccionado, Factura C, emisor monotributista, consumidor final y pesos. Si el caso es de responsable inscripto, detenerse y completar la sección 3.
- [ ] **Autorización.** Registrar la aprobación explícita de Martín para el comprobante concreto, con emisor, punto de venta, tipo, destinatario, fecha e importe. Verificar que no haya tareas antiguas pendientes. Este checklist no autoriza emitir.
- [ ] **Después del piloto autorizado.** Volver a pausar la emisión. Cotejar número, CAE, vencimiento e importe en ARCA, la base y el PDF. Confirmar que el historial y la auditoría coincidan antes de continuar.

## 3. Antes de habilitar lotes o Facturas A y B

- [x] **Simulación local A/B/C.** En la raíz del proyecto, ejecutar `pnpm run simulate:abc` con la emisión desactivada. Usa dos Excel sintéticos en memoria, PGlite temporal, Padrón simulado y un proveedor local de prueba. La prueba exige que el circuito de emisión normal rechace la solicitud. Comprueba los importes y la numeración independiente por serie de 200 A, 200 B y 100 C. No verifica la autorización de ARCA ni la entrega por el procesador de tareas.

- [ ] Definir con el responsable contable las combinaciones admitidas de emisor, receptor, tipo, IVA, moneda, punto de venta y límites de cantidad e importe.
- [x] Implementar y probar con simuladores la admisión del lote en el servidor y en el procesador. Rechazar cambios de selección, entorno o importes después de confirmar. Mantener la protección por comprobante en cada reintento.
- [ ] Validar en simulación un lote representativo de la operación real, con rechazos parciales y respuestas perdidas. Revisar comprobantes y totales. Obtener autorización independiente para el primer lote acotado.

### Etapa 4 · Piloto por lote

Conservar `EMISSIONS_ENABLED=false` durante la preparación. En producción, `ARCA_PRODUCTION_BATCH_REVIEW` permite preparar ventas de Excel para revisión manual. Es incompatible con el piloto individual y con una instancia de solo consulta. La importación deja las filas en Revisión, sin programar envíos.

Después de aprobar, contrastar la empresa, el punto de venta, las filas y los totales del lote completo. El resumen muestra el identificador del lote revisado con la facturación pausada. Para el piloto, el servidor y el procesador exigen que ese identificador coincida con `ARCA_PRODUCTION_BATCH_BINDING`. La confirmación de emisión exige verificar el emisor y las ventas. Ninguna opción reemplaza la autorización explícita de Martín.

Los topes se aplican al lote original, incluidos los comprobantes ya procesados. Si se interrumpe, conciliar los resultados inciertos antes de reintentar. Conservar la selección y el identificador originales. Si hay diferencias, detenerse y revisar. Las pruebas aisladas cubren cambios antes de programar y después de reservar, reintentos y duplicados. Falta repetir la prueba en el puesto definitivo.

### Ensayo de límites y confirmaciones del piloto

En **Importar Excel → Vista previa → Ensayo del piloto A/B/C**, con entorno Producción y facturación desactivada, verificar estos máximos inclusivos. El servidor y el procesador aplican los mismos límites al piloto por lote.

| Control | Máximo |
| --- | ---: |
| Ventas nuevas incluidas | 10 |
| Importe bruto por factura | $100.000,00 |
| Importe bruto del lote | $500.000,00 |

1. Revisar emisor, CUIT, punto de venta, destinatarios y desglose A/B/C. Excluir las ventas registradas y corregir las diferencias con Padrón. Los filtros visuales no alteran la selección.
2. Marcar ambas confirmaciones e ingresar cantidad y total en pesos, sin separador de miles. Usar **Validar ensayo sin emitir**. En una instalación conectada, este paso vuelve a consultar Padrón para los CUIT identificados.
3. Si cambió el archivo, el emisor, la selección o la evidencia fiscal, renovar la vista previa y repetir los controles. El resultado es informativo. No crea aprobaciones, solicitudes, reservas ni CAE y no reemplaza la autorización del piloto individual.

Para repetir los casos de borde sin red ni credenciales, ejecutar `pnpm exec vitest run --config vitest.offline.config.ts pilot-rehearsal.test.ts production-batch-preflight.test.ts`.

### Ensayo de cortes y rechazos en un lote mixto

El mismo comando de simulación prueba aparte 250 ventas A y 250 B. En PGlite se reconstruye un corte con 246 autorizaciones guardadas, dos rechazos, dos respuestas perdidas y 250 ventas sin enviar. La recuperación de la app consulta A y B por separado, incluso si sus números coinciden. Mientras B no responde, el reintento sigue bloqueado. Al volver la conexión se verifica el resultado original sin reenviar. Solo el proveedor simulado procesa las 250 pendientes. El resultado esperado es 249 autorizaciones por serie y dos rechazos que requieren revisión. Queda pendiente ensayar el reinicio completo del puesto.

## 4. Si hay un corte o una diferencia

1. Pausar la facturación en todos los procesos y conservar los identificadores de lote, solicitud e intento. No volver a importar el archivo.
2. En la instalación operativa, con el mismo entorno y la emisión pausada, usar **Lotes → Recuperar lote interrumpido → Recuperar sin emitir**. La copia exclusiva de consultas bloquea esta operación porque modifica la base.
3. Si hay una reserva activa, esperar el período de seguridad. Si falta evidencia de ARCA o difieren números o importes, mantener el bloqueo y conciliar por consulta. No borrar reservas ni modificar intentos manualmente.
4. Verificar resultados, pendientes y rechazos antes de solicitar una nueva autorización. Solo reintentar la solicitud original con su selección inicial.

**Registro de decisión** · Versión ______ · Fecha ______ · Responsable ______ · Alcance autorizado ______ · Evidencia ______ · Pendientes ______
