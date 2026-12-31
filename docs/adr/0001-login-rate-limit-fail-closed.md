# ADR 0001: Login con rate limit por IP y correo, fail-closed

- Estado: aceptado
- Fuente: decisión de producto
- Actualización: desde el [ADR 0008](0008-limites-en-postgres.md) los contadores viven en Postgres, no en Upstash. Límites, ventanas, orden y fallo cerrado no cambian.

## Contexto

El login por credenciales no tenía límite de intentos. Además, `authorize` omitía `bcrypt` cuando la cuenta no existía, estaba inactiva o no tenía hash, lo que permitía enumerar cuentas por tiempo. El mismo mensaje público cubría correo inexistente y contraseña incorrecta.

## Decisión

- Limitar intentos con Upstash, compartidos entre el formulario y el callback de Auth.js: 10 por IP en 10 minutos y 5 por correo normalizado en 15 minutos, antes de consultar SQL o ejecutar `bcrypt`.
- Evaluar primero la IP. La cuota de correo solo se consulta si la IP pasa, para que una IP bloqueada no consuma presupuestos ajenos.
- Contar intentos correctos y fallidos.
- Rechazar el acceso si Redis lanza error o si Upstash responde timeout con `success=true` (timeout de 3 segundos). Esta política fail-closed aplica solo al login.
- Consultar por correo canónico y ejecutar `bcrypt` también cuando falta el hash, con un hash ficticio de costo 12.
- Exigir al menos 14 caracteres en `create-admin` al crear o renovar contraseñas. No aplica esa política al login ni a cuentas existentes.

## Alternativas

No consta una comparación con otros límites, ventanas o proveedores. Queda registrado el rechazo de tratar el timeout de Upstash (`success=true`) como permiso de acceso.

## Consecuencias

- Una caída de Redis impide el login por contraseña hasta que Redis se recupere. Las sesiones ya abiertas no se revocan.
- Una IP con cuota disponible aún puede provocar denegación temporal dirigida por correo. Las IP compartidas comparten presupuesto. Los logins exitosos también consumen cuota.
- Se usa la última entrada de `x-forwarded-for` (`lib/client-ip.ts`): es la que agrega el proxy de entrada, mientras que las anteriores las puede escribir el cliente. Si falta, se comparte el presupuesto `unknown`. El proxy de entrada debe agregar la dirección del cliente al final del encabezado, o reemplazarlo por ella.
- El login con Google no cambia. MFA/TOTP y una política de Google obligatorio para owners quedan como seguimiento.
- No hay migraciones. Revertir este cambio no requiere cambios de datos.
