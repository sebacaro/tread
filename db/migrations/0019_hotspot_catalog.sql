ALTER TABLE app.projects ADD COLUMN IF NOT EXISTS hotspot_catalog jsonb NOT NULL DEFAULT '[]'::jsonb;
