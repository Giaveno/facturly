# Facturly · Checklist de salida a producción

**14/12/2026 · Solo consultas. Mantener la facturación desactivada.**
La instalación local permite consultar Padrón y previsualizar Excel. La base configurada es de prueba. Falta validar el puesto definitivo y el alcance fiscal. La emisión masiva de Facturas A y B desde Excel sigue bloqueada por el código del piloto.

Para revisar los certificados locales, ejecutar **node scripts/vencimiento-arca.mjs** desde la raíz del proyecto. El control avisa cuando faltan 30 días o menos. Solo revisa las fechas de los archivos .crt y .cer en facturly-arca.

## 1. Controles ya realizados

- [x] La copia local arrancó en 127.0.0.1:3000 con ARCA_ENV=production y EMISSIONS_ENABLED=false. El certificado coincide con la clave y está vigente hasta el 31/10/2028. Se conservaron las credenciales de homologación.
- [x] El inicio de sesión respondió 200. La confirmación de importación e Inngest devolvieron 403 por el bloqueo de solo consulta. La vista previa sin sesión devolvió 401. Estas pruebas no consultaron a ARCA.
- [x] Se verificaron en pruebas aisladas el entorno visible, el bloqueo de emisión, las restricciones del piloto y el procesamiento de puntos de venta. Pasaron 114 pruebas específicas en seis archivos.
- [x] Se comprobó la recuperación en tablas temporales de la base de prueba, con reversión al terminar. El [ensayo sin Docker](inngest-local-rehearsal.md) detuvo Inngest tras 250 de 500 ventas simuladas y completó la selección sin duplicados. En otro ensayo se recuperó por consulta el CAE simulado cuya respuesta se perdió.

## 2. Antes del primer comprobante real

Completar estos controles sobre la misma versión candidata. Registrar fecha, responsable y evidencia sin datos personales ni secretos.

- [ ] **Versión final.** Integrar el trabajo de ambos desarrolladores y registrar el commit. Pasar TypeScript, lint, pruebas offline completas y build en una copia aislada.
- [ ] **Puesto y acceso.** Comprobar que el inicio de sesión, los permisos y el cierre de sesión funcionen. Verificar en la barra ARCA Producción y Facturación desactivada. Confirmar el mismo entorno y la pausa en cada proceso que pueda emitir.
- [ ] **Base definitiva.** Identificar la base operativa y separarla de los ensayos. Verificar migraciones, restricciones de duplicados y auditoría. Restaurar un respaldo en una base aislada y cotejar solicitudes, intentos, reservas y CAE.
- [ ] **ARCA sin emitir.** Validar con el responsable el CUIT emisor, la representación, la conexión a WSFE y el punto de venta habilitado para CAE. Contrastar el último número autorizado por tipo con los registros locales. [Diagnóstico de consulta](production-connectivity.md).
- [ ] **Flujo contable.** Con datos sintéticos probar CUIT repetido, IVA sin verificar, filas duplicadas, exclusiones e importación repetida. Conciliar cantidad, neto, IVA y total con el Excel. Comprobar que importar y aprobar generen cero envíos.
- [ ] **Reinicio completo.** Con proveedor simulado reiniciar el puesto, la web y el procesador de tareas a mitad de lote. Comprobar el registro del worker, recuperar desde Lotes y verificar 500 resultados únicos en 500 envíos. Ensayar también un corte de red durante la consulta.
- [ ] **Piloto individual.** Confirmar que el caso elegido sea compatible con el código actual. Solo admite un comprobante seleccionado, Factura C, emisor monotributista, consumidor final y pesos. Si el caso es de responsable inscripto, detenerse y completar la sección 3.
- [ ] **Autorización.** Registrar la aprobación explícita de Martín para el comprobante concreto, con emisor, punto de venta, tipo, destinatario, fecha e importe. Verificar que no haya tareas antiguas pendientes. Este checklist no autoriza emitir.
- [ ] **Después del piloto autorizado.** Volver a pausar la emisión. Cotejar número, CAE, vencimiento e importe en ARCA, la base y el PDF. Confirmar que el historial y la auditoría coincidan antes de continuar.

## 3. Antes de habilitar lotes o Facturas A y B

- [ ] Definir con el responsable contable las combinaciones admitidas de emisor, receptor, tipo, IVA, moneda, punto de venta y límites de cantidad e importe.
- [ ] Implementar y probar la admisión del lote en el servidor y en el procesador. Rechazar cambios de selección, entorno o importes después de confirmar. Mantener la protección por comprobante en cada reintento.
- [ ] Validar en simulación un lote representativo de la operación real, con rechazos parciales y respuestas perdidas. Revisar comprobantes y totales. Obtener autorización independiente para el primer lote acotado.

## 4. Si hay un corte o una diferencia

1. Pausar la facturación en todos los procesos y conservar los identificadores de lote, solicitud e intento. No volver a importar el archivo.
2. En la instalación operativa, con el mismo entorno y la emisión pausada, usar **Lotes → Recuperar lote interrumpido → Recuperar sin emitir**. La copia exclusiva de consultas bloquea esta operación porque modifica la base.
3. Si hay una reserva activa, esperar el período de seguridad. Si falta evidencia de ARCA o difieren números o importes, mantener el bloqueo y conciliar por consulta. No borrar reservas ni modificar intentos manualmente.
4. Verificar resultados, pendientes y rechazos antes de solicitar una nueva autorización. Solo reintentar la solicitud original con su selección inicial.

**Registro de decisión** · Versión ______ · Fecha ______ · Responsable ______ · Alcance autorizado ______ · Evidencia ______ · Pendientes ______
