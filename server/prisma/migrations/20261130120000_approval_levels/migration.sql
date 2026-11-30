-- Two-level approval: an existing request is a first-level sign-off, which is what every
-- request was before this, so the default backfills the whole table correctly.
ALTER TABLE "ApprovalRequest" ADD COLUMN IF NOT EXISTS "level" INTEGER NOT NULL DEFAULT 1;
