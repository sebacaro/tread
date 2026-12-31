-- Only a URL written by the seed can subsequently move with its configured origin.
alter table app.projects add column if not exists seed_prototype_url text;
