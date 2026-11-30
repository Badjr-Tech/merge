-- Add-ons bought on top of a plan. Empty for every existing workspace, which is correct: nobody
-- has bought one, and the plan feature lists are unchanged.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "addons" TEXT[] NOT NULL DEFAULT '{}';
