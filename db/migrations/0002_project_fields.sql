-- Campos de app.projects para la portada, la creación de estudios y su estado.
-- Los cambios de analytics.* (sesiones, eventos, mousemove_grid) están en 0003_mvp_adjustments.sql.

alter table app.projects
  add column status text not null default 'draft'
    check (status in ('draft','active','stopped')),
  add column study_type text not null default 'task'
    check (study_type in ('task','first_click')),
  add column integration text default 'vercel',
  add column screenshot_url text,
  add column participant_count int not null default 0;
