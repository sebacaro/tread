# Participación finalizada

El tracker v=8 carga study.js?v=6. Regenerar los snippets existentes o actualizar
tracker.js?v=8 en los prototipos externos para recibir esta barrera.

Tras finalizar el protocolo, el tracker guarda pt-completed:<project id> en
localStorage y una cookie de respaldo (400 días). Las encuestas guardan
research-completed:<slug> tras confirmar /finish. Volver al enlace muestra
«Ya contestaste, gracias por participar», antes del consentimiento o de crear
sesiones y grabaciones. Abandonar no escribe esta marca y permite retomar.
?test=1 ignora la marca y tampoco la escribe; la vista previa tampoco la escribe.

Es una barrera contra repeticiones accidentales, sin cambios de base de datos.
El almacenamiento pertenece al origen del prototipo o de la encuesta: otro
navegador, otro origen, modo privado o borrar los datos permite repetir.
Si ambos mecanismos están bloqueados no se puede persistir la marca.
No identifica personas ni evita la evasión deliberada o pestañas ya abiertas.
