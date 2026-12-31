# Verificación en dos pasos (TOTP) para propietarios

Segundo factor RFC 6238 (aplicación de autenticación) para el ingreso con **correo y contraseña**.
Se configura en **/admin/security** (solo rol Propietario). No añade dependencias: usa `node:crypto`.

## Decisiones

| Tema | Decisión |
| --- | --- |
| Quién lo exige | Quien se enrola. Ninguna cuenta cambia hasta que activa MFA. `MFA_REQUIRED_FOR_OWNER=1` lo fuerza para propietarios (ver más abajo). |
| Ingreso con Google | **Con MFA activo, Google deja de servir para esa cuenta.** El callback de Google rechaza a un administrador enrolado (redirige a `/login` con el mensaje «ingresa con tu correo, contraseña y código»): Google acredita quién es la persona, no que haya dado el segundo factor de Tread, y aceptarlo dejaría abrir una sesión completa sin TOTP (y sin saber si su cuenta de Google tiene verificación en dos pasos). Sin MFA enrolado, Google funciona exactamente igual que antes. **Quien enrole TOTP debe saber** que desde ese momento entra solo con contraseña y código (o código de recuperación); si pierde ambos, ver *Recuperación*. La pantalla **/admin/security** lo advierte antes de enrolar y mientras MFA está activo. Una cuenta agregada desde *Cuentas* no tiene contraseña: hay que asignarle una con `npm run create-admin` antes de enrolarla. |
| Roles | La pantalla de configuración es solo para `owner`. El segundo paso del ingreso funciona para cualquier cuenta con una fila activa en `app.admin_mfa`. |
| Estado entre pasos | Un token firmado de 5 minutos, **no una sesión**, y **de un solo uso**: el primer código correcto reclama su `jti` en `app.admin_mfa_challenges` (`INSERT … ON CONFLICT DO NOTHING`), y ninguna petición posterior puede reutilizarlo. Un código incorrecto no lo gasta (se puede reintentar dentro de los límites). Sin código válido no se crea cookie de sesión. |

## Flujo de ingreso

1. `authorize` (correo + contraseña) aplica los límites de siempre (IP 10/10 min, correo 5/15 min, fail-closed) y bcrypt.
2. Si la cuenta tiene MFA activo, lanza `MfaRequired` (error de credenciales de Auth.js: no hay usuario, no hay sesión). Lleva un **reto firmado** (HMAC-SHA256, clave derivada de `AUTH_SECRET` con HKDF y etiqueta propia, 5 min, id de cuenta, huella de la contraseña, `jti` aleatorio). La acción del servidor lo devuelve al formulario; por la ruta HTTP de Auth.js solo viaja `code=mfa_required`, sin el token.
3. El formulario envía reto + código. `authorize` lo verifica en este orden: límite por IP (10/10 min) → firma/vigencia del reto → límite por cuenta (5/15 min, también los aciertos) → cuenta activa y contraseña sin cambios desde el paso 1 → código → reclamo del `jti` (un solo uso). El usuario devuelto lleva `mfa: true`.
4. Cualquier fallo devuelve `null` y el mismo mensaje: *«Código incorrecto o vencido. Si el problema continúa, vuelve a ingresar tu contraseña.»*

**Sesión:** el JWT lleva el claim `mfa` (verdadero solo si la sesión nació del segundo paso). En cada petición, si la cuenta tiene MFA activo y el token no lo trae, la sesión se invalida; así caen también las sesiones abiertas antes de enrolar (quien enrola con una sesión de contraseña debe volver a ingresar con código). Los tokens con el claim no hacen la consulta extra.

Códigos aceptados: TOTP de 6 dígitos (SHA-1, 30 s, ventana ±1 paso) o un código de recuperación.

- **Anti-replay:** se guarda `last_used_step`; solo se acepta un paso **mayor** que el último usado, con un `UPDATE` condicional (dos peticiones simultáneas con el mismo código: gana una). Consecuencia: tras iniciar sesión hay que esperar al siguiente paso (≤30 s) para volver a usar la app.
- **Límites:** en Postgres ([ADR 0008](adr/0008-limites-en-postgres.md)), con el mismo manejo que el ingreso (error de la base o `reason: 'timeout'` ⇒ se rechaza). Los límites de contraseña no se tocan. El presupuesto por cuenta solo se alcanza con un reto válido, así que quien adivina códigos desde fuera no puede bloquear a la víctima.
- **Fallo cerrado:** error de base de datos al decidir si hace falta código ⇒ la contraseña no entra. Error al verificar ⇒ `null`, con un registro sin datos sensibles.

## Datos

Tabla `app.admin_mfa` (migración `0024_admin_mfa.sql`, aditiva e idempotente, `lock_timeout 2s`, `statement_timeout 30s`):

- `secret_ciphertext`: secreto de 160 bits cifrado con **AES-256-GCM** (`v1.<iv>.<texto>.<etiqueta>`, IV aleatorio de 96 bits, el id de la cuenta va como dato autenticado: un texto copiado a otra fila no descifra). Clave: `MFA_ENCRYPTION_KEY`.
- `app.admin_mfa_challenges` (`jti`, cuenta, vencimiento): retos ya gastados; cada reclamo borra los vencidos en la misma sentencia, así que la tabla queda en un puñado de filas y no hay tarea de limpieza.
- `last_used_step`, `enabled_at`, `pending_secret_ciphertext` + `pending_at` (alta o re-alta en curso; vence a los 15 min; el factor activo sigue valiendo hasta confirmar el nuevo).
- `recovery_hashes`: 10 códigos de 80 bits (`XXXX-XXXX-XXXX-XXXX`), guardados solo como `sal:SHA-256(sal‖código)` con sal de 16 bytes por código; se comparan todos en tiempo constante y se consumen con un `UPDATE` atómico. Con 80 bits de entropía el hash simple resiste búsqueda offline aun con la base filtrada.

Una versión de Tread anterior a esta migración no lee la tabla: funciona con la migración aplicada y no hace falta tocar `app.admins`.

## Variables de entorno (nombres; sin valores en el repo)

| Variable | Uso |
| --- | --- |
| `MFA_ENCRYPTION_KEY` | 32 bytes en base64 o 64 hex (`openssl rand -base64 32`). Sin ella no se puede enrolar y se rechaza todo código TOTP (no existe clave por defecto ni derivada). **En producción** (`NODE_ENV=production`), si falta o es inválida y hay una cuenta enrolada que ingresa, o `MFA_REQUIRED_FOR_OWNER=1`, el ingreso con contraseña **falla cerrado** con un error claro en el registro del servidor (nombra la variable, nunca un valor), y el segundo paso también (ni siquiera los códigos de recuperación pasan). |
| `MFA_REQUIRED_FOR_OWNER` | `1` rechaza el ingreso con contraseña de propietarios sin MFA. Cualquier otro valor lo deja apagado. |
| `AUTH_SECRET` | Ya existía. Firma (derivada) el reto de 5 min. |

## Despliegue

1. Generar `MFA_ENCRYPTION_KEY` y cargarla en las variables de entorno de cada despliegue que use la base (en Vercel, por ejemplo, Production y Preview). Guardar una copia **fuera** de la base de datos.
2. Crear el respaldo/branch de Neon y aplicar la migración (`node --env-file=.env.local --import tsx scripts/migrate.ts`). **Antes** de desplegar: el código nuevo consulta `app.admin_mfa` en cada ingreso con contraseña y en cada sesión sin claim `mfa`; si la tabla no existe, falla cerrado (nadie entra con contraseña ni mantiene sesión).
3. Desplegar. Sin usuarios enrolados nada cambia.
4. Cada propietario entra a **/admin/security**, escanea el QR, confirma el primer código y guarda los 10 códigos de recuperación.
5. Opcional, cuando todos los propietarios estén enrolados: `MFA_REQUIRED_FOR_OWNER=1`. Un propietario sin MFA no podrá entrar con contraseña; sí con Google, mientras no se enrole (y puede enrolarse desde ahí; al enrolarse Google deja de servirle). Con el flag activo, la clave debe estar cargada o el ingreso con contraseña falla cerrado.

## Rollback

- **App:** volver al despliegue anterior. Ignora la tabla; las cuentas enroladas vuelven a entrar solo con contraseña (el factor deja de exigirse mientras corra la versión vieja).
- **Datos:** no hace falta revertir. Si se quisiera, `drop table app.admin_mfa;` es seguro **después** de revertir la app (con la app nueva y sin tabla, el ingreso con contraseña falla cerrado).
- **Apagar solo el forzado:** quitar `MFA_REQUIRED_FOR_OWNER`; no requiere despliegue de código.

## Recuperación

- Perdió el teléfono: ingresar con un código de recuperación (sirve una vez), entrar a /admin/security y volver a configurar.
- Perdió teléfono y códigos: Google **no** sirve (la cuenta está enrolada) y /admin/security pide un código vigente para desactivar. Hay que usar el SQL de abajo con acceso a Neon, tras verificar la identidad de la persona.
- Perdió `MFA_ENCRYPTION_KEY`: los secretos no se pueden recuperar; restaurar la clave del respaldo. Mientras falte en producción las cuentas enroladas no ingresan (ni con códigos de recuperación). Si no hay respaldo: borrar las filas afectadas (SQL de abajo) y reenrolar con una clave nueva.

```sql
-- Con acceso administrativo a Neon, y solo tras verificar la identidad de la persona:
delete from app.admin_mfa where admin_id = (select id from app.admins where lower(btrim(email)) = lower(btrim('correo@example.com')));
```

Rotar la clave no está automatizado: el prefijo `v1` del texto cifrado deja espacio para hacerlo; hoy se rota reenrolando.

## Límites conocidos

- Un solo factor TOTP por cuenta, sin dispositivos de confianza ni WebAuthn.
- El reto viaja en el estado del formulario; sin un código válido no sirve, vence a los 5 minutos o al cambiar la contraseña, y se gasta al primer éxito. Un reto ya gastado, presentado con un código válido, rechaza el ingreso pero ese código queda gastado.
- Que la contraseña sea correcta se nota cuando la cuenta está enrolada (se pide el código): es inherente al flujo en dos pasos y exige la contraseña correcta.
- Los códigos de recuperación y el TOTP comparten el mismo presupuesto de intentos.
- La clave de cifrado vive en el entorno de la app: protege contra una filtración de la base, no contra quien ya tenga las variables de entorno.
