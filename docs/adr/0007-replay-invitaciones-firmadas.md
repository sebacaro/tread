# 0007: Preparar invitaciones firmadas de replay

Estado: etapa 1. El modo `required` todavía no se recomienda en producción.

El token público del tracker sigue permitiendo iniciar replay con la política actual cuando
`REPLAY_INVITATION_MODE=off` (default). `observe` comprueba invitaciones y guarda
`replay_invitation_reason` sin cambiar admisión, reservas, usos ni bytes de campañas.
`required` exige invitación válida y prueba de posesión para nuevas admisiones: los fallos
de clave, SQL o validación deshabilitan replay, conservando la sesión básica y respuesta 201.
Las sesiones admitidas continúan al vencer/revocar normalmente la campaña.

Se usa HS256 de `jose` (verificación de MAC en tiempo constante), con HKDF-SHA256 y dominio
exclusivo `replay-admission:v1:<kid>`. JWT incluye versión, emisor, audiencia, proyecto,
jti, iat y exp; SQL es autoridad de revocación y cupos. `INVITATION_SIGNING_KEY` debe ser un
secreto aleatorio de al menos 32 bytes, solo servidor, del gestor de secretos del entorno.
Nunca guardarlo en el repositorio, URLs, logs ni variables públicas de Next.
`INVITATION_SIGNING_KEY_VERSION` empieza en `1`; para rotar, publicar otra clave/versión y
conservar las anteriores en `INVITATION_SIGNING_PREVIOUS_KEYS` (objeto JSON versión→secreto)
hasta que venzan sus enlaces. Retirar una versión invalida sus enlaces. Sin clave no se emite
ninguna invitación firmada nueva. En `off`, POST copy devuelve el enlace legacy, sin
clave ni campaña SQL. `observe` no falla cerrado: si falta la clave actual diagnostica
`key_missing` y conserva admisión. Este es el criterio aprobado, corrigiendo la exigencia
anterior contradictoria de fallo cerrado en observe. En `required`, faltar la clave actual
deniega nuevas admisiones incluso si quedan claves anteriores: esas claves siguen siendo
verificables por el validador, pero no habilitan un fallback de admisión ni emisión.

Una campaña vigente por proyecto, 30 días, 100 admisiones acumuladas, 20 MiB de bytes
almacenados más reservas pendientes. El default de admisiones era 30 en 0025 y pasa a 100
desde `0026_replay_invitation_default_100.sql`; los
20 MiB y los 30 días no cambian. Copiar mediante POST autenticado editor/owner y
Origin exacto reutiliza la campaña en observe/required; renovar revoca la anterior. Zod
valida el cuerpo; copy/renew/revoke comparten límites de 20/minuto/usuario y
30/minuto/proyecto, antes de SQL/firma. GET conserva el enlace
legacy y nunca emite capacidades. Roles son globales del panel, como los demás permisos
de proyecto existentes; este cambio no introduce membresías por proyecto.
Los contadores se confirman con la reserva en SQL, orden sesión→proyecto→campaña;
uploads mantienen sesión→contador global→proyecto→campaña. Retención/retirada restan
solo bytes confirmados, nunca usos. No se cambian las reservas ni cuotas de replay ya vigentes.

Share transporta la invitación validada en `pt_invite`, con no-referrer/no-store/noindex;
el tracker limpia el fragmento antes del recorder y guarda invitación y credencial aleatoria
por proyecto/sesión en sessionStorage. Sin storage se conserva solo durante la página;
perder esa credencial impide reanudar una sesión protegida. El digest nunca sale en la
respuesta pública. Ingestión, tareas, finish, upload y retirada comprueban posesión para
sesiones protegidas. Las comprobaciones preliminares rechazan UUID ausentes; cada escritura
pública vuelve a autorizar bajo bloqueo de sesión en la misma transacción Neon HTTP batch
que la mutación. La eliminación/recreación con otro digest no hereda autorización.
La lectura/apertura y comandos de moderación usan su token validado, ligado a proyecto/sesión,
sin necesitar storage del participante; el token de moderación no habilita uploads ni replay.
Bearer y `x-moderator-token` resuelven siempre un actor moderador, identificado por su
administrador. Sin posesión del participante, la allowlist permite solo `read`, `resume`
y `heartbeat`; no permite start/continue/end/observe/finish ni resultados. Los demás
comandos requieren además la credencial del participante y la vuelven a comprobar en SQL.
Los recibos conservan `moderator:<id>`; el token nunca atribuye resultados a `participant`.
El hosting/proxy debe redactar query `invite`/`pt`, cuerpos y cabeceras sensibles; los
controles de aplicación no borran logs de infraestructura ya generados.

Despliegue: verificar 0022/0023 y retención con el operador; respaldar Neon; el operador
ejecuta manualmente `node --import tsx scripts/migrate.ts` con `DATABASE_URL` suministrada
por su gestor de secretos, antes de desplegar con `off`. Debe ser una conexión directa,
sin transaction pooler; el CLI rechaza hosts Neon `-pooler`. El runner usa un cliente conectado
persistente (incluidos los SET de sesión y el lock asesor que impide runners concurrentes),
descubre archivos SQL dentro de directorios y registra cada fase en `public._migrations`:

1. `0025_replay_invitations/01_ddl.sql`, una transacción corta (timeouts 2s/30s):
   columnas nullable y FK `NOT VALID`, funciones/triggers. No escanea sesiones ni construye
   su índice. Aún toma bloqueos DDL fuertes breves: ensayar y aplicar fuera de picos.
2. Tras confirmar commit, `0025_replay_invitations/02_validate.sql`, otra
   transacción: `VALIDATE CONSTRAINT`, sin retener el AccessExclusiveLock de la fase 1.
3. `0025_replay_invitations/03_index.sql` con autocommit, fuera de toda
   transacción: `CREATE INDEX CONCURRENTLY`. No ejecutarlo con `psql -1` ni agrupar sus
   sentencias en una llamada multi-statement del driver. La validación y el índice pueden
   exceder 30s a volumen real; un timeout requiere revisar/ensayar antes de ajustar límites.

Las fases 1/2 y sus filas filename/applied_at se confirman en la misma transacción; un
fallo revierte ambos. La fase 3 se registra solo tras comprobar `pg_index.indisvalid=true`.
Si se interrumpe el índice, repetir el runner detecta el índice inválido, ejecuta DROP INDEX
CONCURRENTLY y lo reconstruye antes de registrar. Si se interrumpe entre construcción y
registro, conserva el índice válido y completa el registro al reanudar. Un registro con otro
nombre, como `0025_replay_invitations.sql`, no sustituye ninguna de las tres fases: cada fase se
registra con su propio filename y su DDL es idempotente. Un registro de fase 3 con índice ausente/inválido
se retira y repara. No ejecutar los SQL sueltos: se perdería la atomicidad del registro.

Antes de ejecutar, revisar todos los archivos pendientes (el runner aplica todos, no solo
0025) y guardar la versión desplegada y el log de la ejecución. Consultar `public._migrations` por los
tres filenames, `pg_constraint.convalidated` e `indisvalid`; no inferir terminación por un
registro genérico ni por un SELECT de diagnóstico. La validación y el índice pueden
alcanzar su timeout a volumen real: revisar/ensayar antes de ajustar límites y reanudar.

Configurar claves y probar emisión, tracker v7 real y transporte; pasar a `observe` y medir.

Una gracia de 30 días y un subpresupuesto de 5 MiB para grabaciones sin invitación pertenecen
a las etapas 2/3: aún no se inicia el reloj, no se implementa ni se anuncia ese aislamiento.
Antes de activar `required` en producción hay que implementar esa transición y comprobar
prototipos remotos/Safari. `required` en esta etapa es para validación/piloto explícito:
sin invitación no hay nuevas grabaciones, aunque el estudio continúa con aviso accesible.
Tampoco se añade revocación de emergencia de uploads, ampliaciones de cupo ni desafíos.

Rollback: volver a `off` o al binario anterior conservando esquema, filas y contadores.
No revertir SQL ni borrar campañas. Una versión anterior de Tread puede insertar sesiones con los defaults
anteriores y seguir subiendo chunks. Volver al binario anterior reabre la admisión pública
y no verifica credenciales/cupos de campaña; no es rollback equivalente de seguridad.
Una invitación compartida filtrada aún permite agotar su cupo; no acredita identidad.
