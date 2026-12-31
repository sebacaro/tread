# Columnas obsoletas

Estas columnas siguen en el esquema. No hay `DROP`, ni cambio de tipo, ni default nuevo, ni migración.

## `app.projects.allowed_origin`

Obsoleta. Ningún lector ni escritor de la app usa el valor. Los proyectos nuevos la dejan en NULL.

`GET /api/projects/[id]` serializa la fila del proyecto y MCP reenvía ese JSON, así que el campo `allowedOrigin` sigue en el contrato. No se retira de la respuesta.

La variable local `allowedOrigin` de `app/share/[slug]/page.tsx` es el origin de `PARTICIPANT_RETURN_URL`, no esta columna.

## `analytics.events.scroll_depth`

Obsoleta. La ingesta no acepta ni escribe `scrollDepth`. El scroll de un clic va en `meta.scrollTop`. El tipo de evento `scroll` sigue permitido; eso no llena esta columna.

`return_to` y `analytics.replay_chunks.blob_pathname` siguen vigentes y no forman parte de esta marca.
