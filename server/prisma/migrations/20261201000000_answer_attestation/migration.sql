-- An answer the assistant helped write has to be confirmed as read and true before it saves.
ALTER TABLE "Question" ADD COLUMN IF NOT EXISTS "aiDrafted" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Question" ADD COLUMN IF NOT EXISTS "attestedAt" TIMESTAMP(3);
ALTER TABLE "Question" ADD COLUMN IF NOT EXISTS "attestedById" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Question_attestedById_fkey') THEN
    ALTER TABLE "Question" ADD CONSTRAINT "Question_attestedById_fkey"
      FOREIGN KEY ("attestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
