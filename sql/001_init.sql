-- Safe inits
CREATE TABLE IF NOT EXISTS jobs (
  id BIGSERIAL PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued', -- queued|running|success|failed
  priority INT NOT NULL DEFAULT 100,
  retries INT NOT NULL DEFAULT 0,
  max_retries INT NOT NULL DEFAULT 2,
  error TEXT,
  size_bytes BIGINT,
  mtime DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at);

-- Trigger to auto-update updated_at
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_set_updated_at') THEN
    CREATE TRIGGER trg_set_updated_at BEFORE UPDATE ON jobs
    FOR EACH ROW EXECUTE PROCEDURE set_updated_at();
  END IF;
END $$;