-- Questions and answers shown on product pages (and as FAQ structured data).
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "faqs" jsonb DEFAULT '[]'::jsonb NOT NULL;
