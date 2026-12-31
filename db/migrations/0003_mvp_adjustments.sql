-- Captura de sesiones y eventos reales: success_kind, consentimiento, tiempo de tarea,
-- taxonomía de eventos ampliada y la grilla de mousemove del heatmap.

alter table analytics.sessions
  add column success_kind text
    check (success_kind in ('declared','direct','indirect','abandoned')),
  add column task_started_at timestamptz,
  add column consented_at timestamptz;

alter table analytics.events
  drop constraint events_type_check,
  add constraint events_type_check
    check (type in ('start','click','mousemove','scroll','finish','abandon'));

create table analytics.mousemove_grid (
  session_id uuid not null references analytics.sessions(id) on delete cascade,
  project_id uuid not null references app.projects(id) on delete cascade,
  screen text not null,
  grid_x int not null,
  grid_y int not null,
  count int not null default 1,
  primary key (session_id, screen, grid_x, grid_y)
);

create or replace function app.bump_participant_count() returns trigger as $$
begin
  update app.projects set participant_count = participant_count + 1 where id = new.project_id;
  return new;
end;
$$ language plpgsql;

create trigger trg_bump_participant_count
  after insert on analytics.sessions
  for each row execute function app.bump_participant_count();
