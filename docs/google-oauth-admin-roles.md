# Google OAuth y roles de administración

Documento operativo del login y de los roles de Tread. Los nombres de variables están en `.env.example`; los valores no van al repositorio.

## Roles

Los roles vigentes son `viewer`, `editor` y `owner`, definidos en `lib/roles.ts`.

- `viewer` (Lector): solo lectura.
- `editor` (Editor): puede editar estudios; no gestiona cuentas.
- `owner` (Propietario): puede editar y gestionar usuarios.

`member` es el valor anterior a estos roles. `normalizeRole` lo trata como `editor`. Un valor desconocido queda como `viewer`. El CHECK de `app.admins.role` todavía admite `member` por compatibilidad de lectura.

El default real es `viewer`:

- `db/schema.ts` y la migración `0015_roles.sql` dejan `role` con default `viewer`.
- El alta en `/admin/accounts` propone `viewer`.
- `scripts/create-admin.ts` usa `viewer` si se omite el rol. Si la cuenta ya existe y se omite el rol, conserva el rol actual.

Nadie se promueve a `owner` de forma automática.

## Comportamiento

- `/login` mantiene email/password y el formulario «Continuar con Google».
- Google exige `email_verified === true` y una cuenta activa previamente registrada en `app.admins`. Las cuentas desconocidas o inactivas vuelven a `/login`; OAuth no crea usuarios.
- Ambos métodos usan el UUID de `app.admins`, no el identificador de Google.
- JWT y `session.user` exponen `id` y `role`. Cada lectura de sesión consulta el estado y el rol actuales en la base, pasados por `normalizeRole`.
- `/admin/accounts` y su enlace lateral están disponibles solo para owners. No se permite quitarse ni cambiarse el rol a uno mismo. La base impide dejar el equipo sin un owner activo.

## Contraseñas y bajas

Las altas por UI guardan `password_hash = ''`. Credentials rechaza ese valor. Quitar acceso pone `is_active = false`. Agregar otra vez un email desactivado lo reactiva con el rol elegido en el formulario.

Los emails nuevos se validan y guardan en minúsculas, sin espacios exteriores. Google y la unicidad usan `lower(btrim(email))`.

## Variables de entorno

Cargar en `.env.local` para desarrollo y en el entorno del despliegue. Nombres exactos, sin valores:

| Variable | Uso |
| --- | --- |
| `AUTH_GOOGLE_ID` | Client ID OAuth de Google. |
| `AUTH_GOOGLE_SECRET` | Client Secret OAuth de Google; solo servidor. |
| `AUTH_SECRET` | Secreto de Auth.js para JWT/cookies. Mantener estable. |
| `DATABASE_URL` | Conexión a la DB del entorno. |

En Google Cloud Console registrar la URI de redirección:

- Desarrollo: `http://localhost:3000/api/auth/callback/google`.
- Despliegue: origen HTTPS real de Tread seguido de `/api/auth/callback/google`.

La verificación en dos pasos de owners está en [owner-mfa.md](owner-mfa.md).

## Primer owner

```sh
npm run create-admin -- owner@example.com owner
```

La firma es `npm run create-admin -- <email> [owner|editor|viewer]`. La contraseña se escribe después, oculta, y debe tener al menos 14 caracteres. No se pasa en la línea de comandos. Si se omite el rol, una cuenta nueva queda como `viewer`.
