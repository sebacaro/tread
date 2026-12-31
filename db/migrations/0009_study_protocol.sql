alter table app.projects add column if not exists task_protocol jsonb;
alter table analytics.sessions add column if not exists study_progress jsonb;
alter table analytics.sessions add column if not exists last_activity_at timestamptz;
create table if not exists analytics.study_commands (
 session_id uuid not null references analytics.sessions(id) on delete cascade,
 command_id uuid not null,
 actor text not null,
 result jsonb not null,
 created_at timestamptz not null default now(),
 primary key(session_id,command_id)
);
create index if not exists sessions_study_activity_idx on analytics.sessions(project_id,last_activity_at) where study_progress is not null;
