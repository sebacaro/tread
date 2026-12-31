# ADR 0002: Cabeceras de seguridad y CSP del panel en enforce

- Estado: aceptado
- Fuente: decisión de producto

## Contexto

Antes, la aplicación solo declaraba CORS público y referrer/robots para reportes. `/admin/accounts` y las acciones de investigación podían abrirse en un iframe externo. El panel usa Next 16 con `cacheComponents` y PPR. Los prototipos pueden vivir en cualquier host HTTPS, y el replay usa frames rrweb.

## Decisión

- Aplicar a `/:path*` las cabeceras `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` sin cámara, micrófono ni geolocalización, y HSTS de 180 días sin `preload` ni `includeSubDomains`.
- Limitar `X-Frame-Options: DENY` y la CSP a `/`, `/login`, `/admin/:path*`, `/projects/:path*` y `/research/:path*`.
- La CSP del panel se sirve en `Content-Security-Policy` en enforce, en las mismas rutas.
- Conservar `script-src 'self' 'unsafe-inline'` porque los nonces por petición exigen render dinámico y son incompatibles con el shell estático de PPR. Producción no permite `unsafe-eval`; desarrollo sí, para el depurador de Next.
- Usar `frame-src 'self' blob: https:` para prototipos HTTPS arbitrarios y frames rrweb.
- Configurar Zod en modo `jitless` en `instrumentation-client.ts` antes de cargar esquemas del cliente, porque el sondeo `Function` de Zod violaba `script-src`.
- Dejar tracker, replay, study, APIs públicas, `/share/*`, `/s/*` y `/r/*` sin la CSP del panel ni `X-Frame-Options`, para no restringir embeds ni snippets de terceros.

## Alternativas

- Nonces por petición: descartados mientras siga PPR. Los nonces requieren render dinámico.
- Lista de hosts de confianza en `frame-src`: descartada porque rompería el requisito de prototipos HTTPS arbitrarios.
- CSP global, proxy o CSP en rutas públicas: no se añadieron.
- Mantener Report-Only: descartado. La política vigente es enforce.

## Consecuencias

- `unsafe-inline` no impide JavaScript inline inyectado ni XSS. Pasar a nonces exige un cambio de render y caché, fuera de PPR.
- `frame-src https:` no restringe destinos de frame a proveedores de confianza. Cualquier host HTTPS queda permitido. Los documentos cross-origin conservan su propia política; el sandbox de rrweb no cambia.
- Las rutas públicas y las APIs no reciben la CSP del panel.
- La evidencia local cubre Chrome y fixtures HTTPS controlados. No cubre todos los prototipos de terceros, otros motores ni un login completo con cuenta Google.
- No consta un colector de reportes CSP. En Report-Only las infracciones se inspeccionaban en el navegador.
