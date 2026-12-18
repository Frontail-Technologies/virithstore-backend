-- Products can be delivered by the Aluu top-up API instead of by hand.
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "provider" varchar(30) DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "provider_game_code" varchar(100);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "provider" varchar(30);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "provider_reference" varchar(100);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "provider_status" varchar(30);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "provider_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "provider_synced_at" timestamp;--> statement-breakpoint
-- The provider sweeper scans paid orders still waiting on a provider.
CREATE INDEX IF NOT EXISTS "orders_provider_open_idx" ON "orders" ("provider_synced_at") WHERE "provider" IS NOT NULL AND "status" = 'processing';
