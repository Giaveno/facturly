# Control fiscal y notas de débito

La ruta `/control-fiscal` es independiente del menú, el tablero y los reportes. Requiere sesión y un ambiente fiscal explícito. La pantalla consulta datos locales. No inicia sesión en ARCA, reserva números, persiste borradores ni solicita CAE.

## Probar un ajuste

1. Elegí la empresa e ingresá el tipo, punto de venta y número de una factura aprobada en Facturly para el ambiente mostrado.
2. Indicá la fecha del hecho que motivó el débito, el motivo y el total adicional en pesos, incluido el IVA cuando corresponda. Ingresá el adicional, no el nuevo total de la factura.
3. Elegí **Ver nota sin emitir** y verificá la factura asociada, la letra, las fechas y el desglose. Si cambiás un dato, la vista previa anterior se descarta.

| Factura | Nota de débito | Tratamiento del importe |
| --- | --- | --- |
| A, tipo 1 | A, tipo 2 | Neto e IVA |
| B, tipo 6 | B, tipo 7 | Neto e IVA |
| C, tipo 11 | C, tipo 12 | Sin IVA discriminado |

La simulación toma una factura individual y mantiene empresa, receptor, concepto, punto de venta y alícuota. Para servicios conserva el período original y propone como vencimiento la fecha posterior entre la de la nota y el vencimiento original. Los ajustes con varias alícuotas, tributos o importes exentos requieren revisión manual. Los registros históricos sin una factura aprobada en `comprobantes` no son elegibles.

El control de 15 días corridos toma como referencia el hecho que origina el ajuste según la [RG 4540 de ARCA](https://biblioteca.arca.gob.ar/search/query/norma.aspx?p=t%3ARAG%7Cn%3A4540%7Co%3A3%7Ca%3A2019%7Cf%3A31%2F07%2F2019). La pantalla usa el calendario argentino.

## Interpretar las alertas

La consulta se repite cada minuto con la página abierta. **Actualizar** solicita una lectura inmediata. Si falla la consulta, la pantalla informa la interrupción. Los avisos no se envían por correo ni funcionan como monitor en segundo plano.

| Señal | Criterio y acción |
| --- | --- |
| Certificado | Aviso a 30 días y prioridad alta a 7 días. Revisar también si falta, venció, es ilegible o todavía no entró en vigencia. |
| Comprobante incierto o reserva demorada | Verificar antes de reintentar. Las reservas pendientes aparecen a los 10 minutos. |
| Serie bloqueada | Conciliar las reservas inciertas o con propietario vencido. No liberar la numeración manualmente. |
| Rechazo o solicitud fallida | Revisar el detalle en el circuito de comprobantes. Se cuentan los eventos de las últimas 24 horas. |

Las señales pueden corresponder al mismo incidente. Los conteos abarcan todas las empresas del ambiente elegido. El estado local del certificado no prueba la disponibilidad de ARCA ni la validez de una delegación.

## Integración

La migración `0020_debit_notes` amplía la restricción de tipos de `comprobantes`. Antes de integrar, comprobar la secuencia de migraciones de ambas ramas y verificar la restauración del respaldo en una base separada. La emisión productiva de notas queda fuera del piloto. Si una consulta de recuperación de débito carece de una referencia inequívoca a la factura original, requiere revisión manual.
