-- How a number question's figure reads back: number | dollars | percent. Display only.
ALTER TABLE "Question" ADD COLUMN IF NOT EXISTS "numberUnit" TEXT;
