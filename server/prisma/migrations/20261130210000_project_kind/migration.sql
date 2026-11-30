-- Grant or RFP. Everything that existed before this was a grant application, which is what the
-- default backfills, so no project changes behaviour until someone chooses otherwise.
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'grant';
