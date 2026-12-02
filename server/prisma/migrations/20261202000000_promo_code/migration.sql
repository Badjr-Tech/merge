-- The partner or event promo code a workspace signed up with.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "promoCode" TEXT;
