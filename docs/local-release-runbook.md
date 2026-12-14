# Facturly en Windows: arranque, operación y recuperación

**Estado: no habilitar facturación real por lotes.** La aplicación puede correrse localmente y ensayarse con datos sintéticos. Eso no habilita producción fiscal ni certifica la instalación de destino.

Ver el [checklist de salida a producción](checklist-salida-produccion.md) para distinguir los controles de consulta, piloto individual y lotes.

## Preparar y arrancar

1. Anotar la revisión de código, las versiones de Node, pnpm e Inngest, y el perfil que se va a usar. **Local** describe dónde corre la web; no indica a qué base se conecta ni en qué ambiente fiscal emite. Comprobar los tres por separado, sin copiar claves, certificados ni cadenas de conexión.
2. En un checkout aislado, sin credenciales operativas, correr `pnpm typecheck --incremental false`, `pnpm exec vitest run --config vitest.offline.config.ts` y `pnpm build`. Registrar el resultado sobre la misma revisión candidata. Estos controles no verifican un arranque integrado ni una conexión fiscal.
3. En una instalación descartable con base y proveedores de prueba, comprobar la migración desde una copia representativa y que el respaldo se pueda restaurar en otra instancia. La migración `0019` agrega `emission_requests.failed_at`; se ensayó en PGlite, **no se aplicó a la base operativa**. No usar `db:push` ni revertir el esquema borrando estados fiscales.
4. Mantener la emisión desactivada en web y worker durante el arranque del puesto. Iniciar el scheduler del perfil, iniciar la web, comprobar que el worker quede registrado en el scheduler y abrir Facturly. Revisar que el ambiente visible, el emisor y el estado de los lotes coincidan con lo esperado. Repetir el arranque después de reiniciar Windows; guardar el procedimiento validado para ese puesto.

Para el ensayo fiscal usar únicamente un gateway simulado y el [ensayo aislado de Inngest](inngest-local-rehearsal.md), no apuntar el ensayo al puesto operativo. El interruptor de emisión no sustituye el aislamiento: otras funciones aún pueden consultar proveedores. **Inngest Dev Server es para pruebas**; en el ensayo, `--persist` no preservó la cola activa después de un corte. Para una instalación definitiva, validar antes el arranque firmado de Inngest y la persistencia de su cola y estado. Docker no es un requisito de Facturly.

## Operar y recuperar

1. Elegir empresa y lote. Importar el Excel, corregir o excluir filas y revisar el total antes de aprobar. **Aprobar no emite**. La emisión se solicita por separado y requiere confirmar el ambiente y la selección.
2. Consultar **Actualizar emisión** y conservar el identificador de solicitud e intento, el ambiente y los conteos de resultados. Una solicitud guardada no equivale a una solicitud programada; una programada tampoco equivale a comprobantes emitidos.
3. Ante un corte, volver a la **solicitud original**, revisar su estado y usar solo la acción que ofrezca Facturly:

| Situación | Acción |
| --- | --- |
| Guardada; programación pendiente | **Reintentar programación** desde la solicitud original. Mantiene el intento y el ID del evento. |
| Programada o activa, sin cierre confirmado | Actualizar estado y verificar el scheduler. No abrir otra solicitud para las mismas ventas ni desbloquear por antigüedad, por reinicio o porque el panel esté vacío. |
| Autorización incierta | No reenviar. Escalar para [conciliación de la reserva](emision-arca.md#recuperar-una-serie) por consulta en el mismo ambiente, emisor, punto de venta y tipo. Si falta evidencia, conservar el bloqueo. |
| Intento cerrado y reintento disponible | **Reintentar solicitud original**. Verificar que no cambió el ambiente ni la selección, y que los comprobantes terminados no se vuelvan a enviar. |

Si se perdió la cola y no llegó el cierre, pausar la emisión en todos los procesos. En la instalación operativa, con el mismo entorno, usar **Lotes → Recuperar lote interrumpido → Recuperar sin emitir**. Si la serie está en uso, esperar el período de seguridad. Si no se puede conciliar, conservar el bloqueo y escalar con la referencia y los registros sin secretos. No modificar `failed_at`, borrar reservas o recrear el lote para forzar el avance.

## Criterios de salida

- [ ] Build, pruebas offline y restauración/migración de prueba pasan para la misma revisión. El puesto puede arrancar después de reiniciar sin depender de procedimientos improvisados.
- [x] Ensayo con **500 comprobantes sintéticos** desde navegador y con Inngest aislado. Se cargaron 501 filas, se corrigió una y se excluyó otra. La aprobación generó cero envíos. La confirmación terminó con 500 comprobantes finalizados en Lotes y 500 CAE simulados únicos en Facturas.
- [ ] Corte a mitad de lote y reinicio de scheduler; repetir con los procesos y almacenamiento del puesto reiniciados. Incluir autorización simulada aceptada con respuesta perdida. Se completan los 500 comprobantes con exactamente 500 envíos únicos, recuperando el CAE original por consulta; si falta evidencia, se bloquea sin duplicar. Un bloqueo seguro demuestra protección, **no** demuestra que el lote se pueda retomar.
- [ ] Autorización separada y alcance fiscal habilitado: la implementación actual de producción restringe el piloto a **una factura seleccionada**, con condiciones fiscales específicas. Para liberar emisión productiva **por lotes** hace falta cerrar ese alcance y validarlo expresamente; ni Redis ni el ensayo sintético amplían la admisión fiscal.

**Recuperación del worker y PGlite (14/12/2026).** En una copia local descartable se cortó el worker cuando el simulador había autorizado el comprobante 251, antes de devolver su respuesta. El nuevo proceso abrió la base persistida, comprobó que la conciliación seguía bloqueada antes del vencimiento de la reserva y, con el reloj de conciliación adelantado solo en el ensayo, consultó y recuperó el CAE original. El mismo intento de Inngest completó el lote con 500 autorizaciones únicas en 500 envíos. El scheduler permaneció activo durante este ensayo. Los reinicios del scheduler y Redis se comprobaron por separado. El corte simultáneo de todos los componentes y el reinicio del puesto siguen pendientes.

### Preparar la ampliación del piloto

El modo de lote productivo debe ser una admisión explícita y acotada, no una lista libre de IDs ni un atajo para ignorar el piloto. Antes de habilitarlo, definir emisor, punto de venta, tipos y límites admitidos; hacer que el servidor valide y conserve la selección aprobada y el entorno, desde la confirmación hasta el envío. Cada revisión o reintento debe rechazar una selección modificada, no aprobada, fuera de alcance o perteneciente a otro entorno.

Orden sugerido: probar esos rechazos con el proveedor simulado, ensayar la recuperación integral en la PC de destino y recién después considerar un lote productivo pequeño, con autorización explícita del operador. No pasar al lote siguiente si hay un CAE incierto, un intento sin cierre confirmado o diferencias entre el total aprobado y los resultados.

**Primer paso implementado, sin activación:** el [preflight de admisión inicial](../src/lib/emission/production-batch-preflight.ts) comprueba un lote interno exacto, emisor, punto de venta, conteo y topes por comprobante y por lote en centavos. Comprueba que coincidan los IDs y las aprobaciones vigentes y que se mantenga el alcance del piloto (Factura C de bienes, monotributista, pesos y consumidor final anónimo). No agrega variables, rutas ni permiso de emisión. Los valores de las pruebas son sintéticos, no topes operativos ni fiscales.

Para integrarlo, falta:

1. Acordar el primer emisor, punto de venta, cantidad máxima y ambos montos máximos. No hay valores permisivos por defecto.
2. Leer candidatos y alcance exclusivamente de registros del servidor. En la confirmación persistir selección, entorno y límites bajo bloqueo, y enlazar la admisión al intento y sus ítems. Verificar antes de programar y antes de reservar/enviar. Mantener los controles fiscales actuales y no ampliar el alcance por vías manuales.
3. En reintento, comprobar la pertenencia al alcance original y revalidar las filas pendientes, sin volver a exigir estado aprobado a las ya terminadas ni reformular los topes sobre un subconjunto. Conciliar los CAE inciertos antes de reenviar.
4. Probar el recorrido integrado con ARCA simulado y verificarlo en la PC de destino antes de considerar una activación productiva.
