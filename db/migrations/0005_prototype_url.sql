-- El link de invitación (get_participant_link) lleva a /share/[slug], que redirige al
-- prototipo. Para eso el proyecto guarda la URL del prototipo.

alter table app.projects
  add column prototype_url text;
