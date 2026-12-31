# ADR 0004: Límites de replay y reserva de capacidad por sesión

- Estado: aceptado
- Fuente: decisión de producto, [docs/replay-admission.md](../replay-admission.md)
- Actualización: desde el [ADR 0008](0008-limites-en-postgres.md) los límites viven en Postgres, con fallo cerrado tras 3 s en vez de 1 s de Redis.

## Contexto

Las cuotas de grabaciones nuevas  quedaron acotados. Quedaba un riesgo: con el token público, tres sesiones de 20 MiB podían agotar los 50 MiB de replay del proyecto. La reserva de capacidad por sesión evita que un upload gaste la reserva de otra sesión en curso.

## Decisión

Cuotas:

- Sesiones nuevas: 20 MiB y 500 chunks. Techo efectivo de 50 MiB por proyecto para esas sesiones. Cuota global de 200 MiB. 300 uploads/min/proyecto.
- `0022` marca filas existentes con `replay_budget_enforced=false` y pone default true en filas nuevas, para no cortar grabaciones ya en curso.
- Timeout de Redis de 1 s y rechazo de la solicitud si falla. Validar el token antes de consumir presupuestos de proyecto.

Reserva:

- Reservar para cada grabación nueva el mínimo de 20 MiB, el 25% del espacio libre tras reservas vigentes, y el margen por encima del 25% protegido del proyecto. El tope de proyecto para grabaciones nuevas sigue en 50 MiB.
- Limitar admisiones nuevas a 5 por proyecto/IP/minuto y 20 por proyecto/minuto. El muestreo determinista corre antes de gastar esos límites o reservar.
- Dejar `replay_admission_enforced` en default `false` en SQL y Drizzle. Solo `analytics.admit_replay` activa la protección, para que las sesiones de una versión anterior de Tread sigan funcionando tras migrar y tras un rollback de la app.
- Vencer reservas sin upload a los 10 minutos. Liberar reservas no usadas al finalizar, abandonar o retirar.
- Si replay se deniega, la creación de sesión sigue respondiendo 201. El diagnóstico queda en `replay_rejection`, en el visor autenticado y en logs.

## Alternativas

- Default `true` de `replay_admission_enforced`: descartado. `docs/replay-admission.md` exige default `false` para compatibilidad de migración y rollback.
- Invitación firmada o capacidad verificable antes de admitir replay: quedó como seguimiento y se documenta en el ADR 0007.

## Consecuencias

- Aplicar `0023_replay_admission.sql` antes de desplegar el código que la usa.
- Rollback: revertir primero la aplicación. `0023` sigue compatible con sesiones de una versión anterior de Tread. El procedimiento de base está en `docs/replay-admission.md`. No borrar sesiones, chunks ni historial de migraciones.
- El token público no distingue participantes legítimos. El abuso sostenido aún puede competir por admisiones nuevas o llenar el espacio no reservado.
- Un recorder inactivo más de 10 minutos deja de grabar; los clics siguen. Los flushes tardíos dependen del espacio libre, sin gastar la reserva de otra sesión viva.
