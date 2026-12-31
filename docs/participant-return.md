# Regreso de participantes después de una tarea

## Flujo implementado

Un enlace de participante puede incluir `return_to` además de `pt` y `ref`:

```text
/share/{slug}?pt={participant-token}&ref={participant-ref}&return_to={URL-de-regreso-codificada}
```

`app/share/[slug]/page.tsx` mantiene los controles existentes de token, disponibilidad y URL del prototipo. Solo propaga `return_to` al prototipo si se cumplen ambas condiciones:

1. Es un único string que `new URL()` puede interpretar como URL absoluta con protocolo `http:` o `https:`, sin usuario ni contraseña.
2. Su `URL.origin` coincide exactamente con el `URL.origin` de `PARTICIPANT_RETURN_URL`.

El origin incluye protocolo, host y puerto. Se usa la normalización estándar de `URL`: mayúsculas en el hostname y puertos predeterminados explícitos no crean origins distintos. No se comparan prefijos de texto ni sufijos de dominio. La ruta de regreso puede ser distinta de la ruta de la variable de entorno.

URLs inválidas, relativas, de otros protocolos, origins distintos o parámetros repetidos se ignoran silenciosamente. Si `PARTICIPANT_RETURN_URL` falta o no se puede interpretar como URL, también se omite el regreso. El redirect normal al prototipo y la propagación de `ref` continúan funcionando.

## URL de vuelta

`public/tracker.js` lee `return_to` de `location.search` al cargar. En una finalización normal (`first_click`, click en `stop-session` o la API existente `PrototypeTracker.finish()`), agrega o reemplaza exactamente estos dos parámetros:

| Parámetro | Valor |
| --- | --- |
| `screen` | `currentScreen()` al ejecutar `finish()`. |
| `t` | `Date.now() - taskStartedAtLocal` en ese mismo momento, en milisegundos. |

Los mismos valores se registran en el evento `finish`. Se conservan los demás query params y el fragmento del destino. No se agrega `ref`, `pt`, token de sesión ni un indicador de éxito al regreso.

Ejemplo:

```text
return_to: https://research.example/complete?run=123#result
regreso:  https://research.example/complete?run=123&screen=confirmation&t=1250#result
```

La navegación usa `location.href`, después de que se resuelva `send(true)`: primero se espera la creación de la sesión y luego el envío de datos finales con el `keepalive` existente. La promesa abarca también los reintentos 429 ya existentes (hasta tres reintentos, con demoras de 1, 2 y 4 segundos), para evitar que el regreso cancele el lote pendiente. Se conserva el criterio de envío de mejor esfuerzo: ante un fallo de red, rechazo definitivo o agotamiento de reintentos, el regreso no certifica que el servidor haya persistido los datos.

El handler de `pagehide` conserva su comportamiento y no redirige. Si ocurre `pagehide` mientras una finalización normal espera su envío, se cancela también esa navegación pendiente para respetar la salida del usuario. No se modificó la lógica de grabación ni su parada.

Sin `return_to` no hay nueva navegación ni espera en el flujo de finalización. El tracker también valida el destino antes de navegar: al crear la sesión, `POST /api/sessions` devuelve `returnOrigin`, el origin de `PARTICIPANT_RETURN_URL` (o `null` si falta, no es HTTP/HTTPS o lleva usuario o contraseña). El tracker solo vuelve a un `return_to` HTTP/HTTPS, sin usuario ni contraseña y con ese mismo origin. Un `return_to` puesto a mano en una visita directa al prototipo, que no pasó por `/share`, no saca al participante hacia otro sitio.

La URL del prototipo sigue la misma regla: HTTP o HTTPS, con host, sin usuario ni contraseña y de hasta 2048 caracteres. La API de proyectos, la de estudios, el MCP y la pantalla de configuración la rechazan de otro modo, y `/share` no redirige a una URL guardada antes que no la cumpla.
