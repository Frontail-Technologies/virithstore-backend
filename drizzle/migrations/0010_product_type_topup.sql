-- Game top-ups get their own product type (delivered like digital services, listed under One-Tap Top-Up).
ALTER TYPE "product_type" ADD VALUE IF NOT EXISTS 'topup';
