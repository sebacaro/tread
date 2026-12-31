-- Un estudio puede tener varias pantallas, cada una
-- con su propio screenshot, en vez de un único screenshot por proyecto.

create table app.screen_screenshots (
  project_id uuid not null references app.projects(id) on delete cascade,
  screen text not null,
  url text not null,
  updated_at timestamptz not null default now(),
  primary key (project_id, screen)
);
