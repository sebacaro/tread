# Disponibilidad antes del consentimiento

El tracker no muestra consentimiento ni crea una sesión hasta que el proyecto está activo.

`GET /api/ingest?projectId=…` devuelve solo `active` o `unavailable`. Exige que el id y el token coincidan. Un proyecto inexistente, eliminado, detenido o en borrador, y unas credenciales incorrectas, responden igual. El límite por IP y proyecto corre antes de consultar la base. La respuesta no usa cookies y lleva `no-store`. El mismo endpoint acepta GET por CORS.

`public/tracker.js` espera esa respuesta antes de crear identificadores locales, enviar el catálogo o insertar el consentimiento. Revalida cada 60 segundos. Si el proyecto deja de estar disponible, o sesiones, ingest o tareas responden 401/403, descarta la cola, detiene la grabación y los temporizadores, destruye el panel y retira el modal. `public/study.js` no pinta respuestas pendientes después de esa destrucción. El modo `test=1` conserva su semántica para estudios activos.

El snippet actual es `tracker.js?v=8`. Ese script carga `study.js?v=6`. Los prototipos con un snippet anterior deben regenerar la integración. Cambiar el prompt no actualiza copias ya pegadas.

El velo del participante usa negro al 50 %, z-index 2147483645, por debajo del panel (2147483646). Es `aria-hidden` y `pt-no-capture`. Bloquea toques y pone `#phone` inert mientras se espera una acción. Al destruir el estudio restaura el estado inert previo. El tracker ignora clics con ancestros `pt-no-capture` y ambos reproductores ocultan esa clase. No cambia `#phone`, `data-screen`, `data-hotspot` ni el esquema de eventos.
