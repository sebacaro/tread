# ADR 0008: Límites de solicitudes en Postgres, sin Redis

- Estado: aceptado
- Fuente: decisión de producto
- Reemplaza el proveedor de límites de los ADR 0001 y 0004. Sus límites, ventanas y reglas de fallo cerrado siguen vigentes.

## Contexto

Todos los límites de solicitudes vivían en Upstash Redis: ingreso, códigos MFA, estudios y reportes públicos, tracker, replay e invitaciones. Era un segundo servicio que crear, pagar y configurar, y Upstash da una sola base gratis por equipo de Vercel. MFA y los retos de un solo uso ya estaban en Postgres.

## Decisión

- Guardar los contadores en la misma base Neon, en `app.rate_limit_hits`, con la función `app.rate_limit_hit` (migración `0032_rate_limits.sql`, idempotente).
- Mismo algoritmo que antes: ventana deslizante estimada con dos ventanas fijas, donde la anterior pesa según cuánto se solapa aún, redondeada hacia abajo como en Upstash. Una solicitud rechazada no se cuenta.
- Atómico bajo concurrencia: la fila de la ventana actual se crea si falta y se bloquea (`for update`), así que dos solicitudes no pueden tomar el último cupo. El reloj es el de la base, igual para todas las instancias.
- Mismos límites, ventanas y prefijos (`lib/ratelimit.ts`, comprobados en `test/public-ratelimit.test.mjs`).
- Fallo cerrado en todos: un error de la base, una respuesta inválida o una espera de más de 3 s rechazan. Antes el tope era 1 s salvo ingreso y MFA; 3 s cubre el arranque de un cómputo Neon suspendido.
- Las claves son un HMAC-SHA256 del prefijo y el identificador (IP, correo, id), con una subclave HKDF del secreto de Auth.js (`AUTH_SECRET`, o el alias `NEXTAUTH_SECRET` como lo lee Auth.js). Ningún dato personal queda en claro y un digest no se revierte probando direcciones IPv4.
- La dirección sale de `X-Forwarded-For` solo en Vercel o con `TRUST_PROXY=true` (un proxy propio que agrega la dirección). Sin eso, Next.js deja pasar lo que manda el cliente, así que se ignora y todos comparten un presupuesto. IPv6 cuenta por /64.
- Los límites aplican en todo entorno, también en desarrollo local; ya no hay excepción por falta de Redis.
- Cada llamada que crea una fila borra hasta 8 filas vencidas (`skip locked`), así que la tabla sigue al tráfico de las dos últimas ventanas, como la expiración de Upstash, y no depende del cron.
- El cron diario corre primero el borrado de lo que quede, en lotes y con un presupuesto de 60 s, y responde 500 si quedan filas o si falla.

## Alternativas

- Mantener Upstash: descartado por el servicio extra y el límite del plan gratis.
- Contadores en memoria del proceso: descartado. Varias instancias no compartirían presupuesto.

## Consecuencias

- Cada solicitud limitada hace una consulta más a la base. Si la base no responde, se rechazan también el ingreso y los códigos, como antes con Redis caído.
- Cambiar `AUTH_SECRET` reinicia todos los presupuestos.
- La tabla guarda una fila por clave y ventana viva (hasta 30 min con la ventana más larga, de 15 min). Sin proxy declarado, una instalación propia comparte un solo presupuesto por dirección: hay que poner el proxy y `TRUST_PROXY=true`.
- Revertir: la versión anterior ignora la tabla; basta volver a configurar Redis.
