# ADR 0005: MCP en solo lectura por defecto

- Estado: aceptado
- Fuente: decisión de producto, [mcp-server/README.md](../../mcp-server/README.md)

## Contexto

El servidor MCP publicaba herramientas de escritura y borrado en el catálogo de arranque. Un modelo o un cliente podía invocar mutaciones sin una habilitación explícita del operador. `confirm` compara valores del llamador y no demuestra aprobación humana.

## Decisión

- Arrancar MCP 1.3.0 en solo lectura: 13 herramientas de lectura (5 de Tread y 8 de Investigación).
- Registrar las 9 escrituras solo si el operador define `MCP_ALLOW_WRITE=1` en el entorno del proceso (22 herramientas).
- Registrar `delete_project` y `clear_project_sessions` solo si además `MCP_ALLOW_DESTRUCTIVE=1` (24 herramientas). `MCP_ALLOW_DESTRUCTIVE=1` solo no habilita escritura ni borrado. Cualquier valor distinto de `1` no habilita.
- El control principal es el catálogo de arranque. No hay herramienta ni argumento para que el modelo cambie esos permisos. Tras cambiarlos hay que reiniciar el proceso y redescubrir el catálogo.
- Conservar `confirm` como defensa secundaria, igual al `projectId` o, en `create_project`, al `name`.
- Envolver respuestas y errores de API en `{ untrusted_participant_content: true, note, data }`.
- Restringir archivos locales a `MCP_WORKSPACE_ROOT` y validar estructura de capturas PNG/JPEG/WebP.

## Alternativas

- Dejar `confirm` como control principal: descartado. El README lo trata como defensa secundaria.
- Otras alternativas de catálogo: no consta.
- Tokens de API con alcance de escritura: los tokens de `lib/api-tokens` solo autorizan lecturas de Investigación.

## Consecuencias

- Los clientes existentes deben reiniciar, redescubrir herramientas, habilitar permisos de forma explícita, enviar `confirm` y decodificar el sobre antes de procesar `data`.
- Habilitar escritura entrega esas capacidades a toda la sesión MCP. El README pide mantener el análisis de participantes en solo lectura.
- El sobre reduce el riesgo de prompt injection; no lo elimina.
- TOCTOU conocido: un proceso local puede sustituir un directorio ancestro entre `realpath`/`lstat` y `open`. Node no ofrece `openat`. La raíz debe estar bajo control del usuario.
- La política se comprueba con las pruebas del servidor MCP. No sustituye una revisión del operador antes de habilitar escritura.
