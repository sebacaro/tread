# ADR 0003: Ingesta con Zod, cuotas y retención apagada por defecto

- Estado: aceptado
- Fuente: decisión de producto

## Contexto

La ingesta pública de analytics no validaba el contrato de los snippets ni acotaba la admisión por sesión y proyecto. Un borrado de retención activo por defecto habría eliminado datos sin una decisión explícita de operación.

## Decisión

- Validar el cuerpo con Zod estricto antes de insertar: enums, rangos y largos máximos; 256000 bytes por request, 8192 eventos, 4096 celdas y 100 pantallas por lote. Aceptar todos los estados de arranque que emite `tracker.js`, incluido `declined`.
- Reservar presupuesto SQL atómico para una sesión del proyecto y consentida: 50000 eventos/celdas y 32 MiB de admisión. `replay_error` tiene 200 eventos y 256 KiB propios, también en lotes mixtos y después de `finish`.
- Limitar a 3000 requests/min/proyecto, además del límite por IP. Saturar contadores `mousemove` en int32.
- Dejar la retención de analytics apagada por defecto. Si `ANALYTICS_RETENTION_DAYS` falta, está vacío o solo tiene espacios, no se consulta ni se borra. El rango válido es 30..3650. `ANALYTICS_RETENTION_DRY_RUN` queda en true salvo el valor exacto `false`.
- Cada ejecución procesa como máximo 2500 `events` y 2500 `mousemove_grid`. Solo toca sesiones cerradas antiguas de proyectos detenidos, y conserva referencias de research live.
- Aplicar la migración idempotente `db/migrations/0021_ingest_budget.sql` antes del código, con respaldo. `scripts/migrate.ts` envía cada archivo y su registro en una transacción, con `lock_timeout` y `statement_timeout`.

## Alternativas

No consta una comparación con otro validador distinto de Zod, ni con otra política de retención distinta de apagada por defecto y dry-run. Revertir el código no recupera datos ya borrados, y no hay respaldo automático por ejecución.

## Consecuencias

- Los tokens públicos pueden crear sesiones nuevas y renovar presupuestos. El endurecimiento es por sesión, no una admisión verificable de participantes.
- No cubre una cuota durable por proyecto y mes.
- Activar borrado exige configurar los días y poner exactamente `ANALYTICS_RETENTION_DRY_RUN=false`, después de revisar conteos, política y respaldo.
- Los contadores históricos empiezan en cero. Revertir la aplicación y dejar columnas e índices es seguro.
- La migración debe aplicarse en la base de la instalación antes de desplegar el código que la usa.
