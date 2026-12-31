-- Provenance for the demo seed. Only scripts/demo-data.ts writes these columns, each with a digest of
-- the row's own id, so a row that merely shares a demo id, slug, email or token (imported from
-- another installation, say) is never taken for the seed's. The app never reads or copies them.
alter table app.admins add column if not exists demo_seed_mark text;
alter table app.projects add column if not exists demo_seed_mark text;
alter table app.research_studies add column if not exists demo_seed_mark text;
alter table app.research_reports add column if not exists demo_seed_mark text;
