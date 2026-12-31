ALTER TABLE app.projects ADD COLUMN IF NOT EXISTS screen_catalog jsonb NOT NULL DEFAULT '[]'::jsonb;
