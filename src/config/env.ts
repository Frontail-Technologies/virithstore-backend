const isTest = Bun.env.NODE_ENV === "test";
const isProduction = Bun.env.NODE_ENV === "production";

const missing: string[] = [];

/** Reads a required variable; in tests a placeholder is used so pure-function tests can import modules. */
function required(name: string, testFallback: string, minLength = 1): string {
  const value = Bun.env[name]?.trim();
  if (!value) {
    if (isTest) return testFallback;
    missing.push(`${name} is required`);
    return "";
  }
  if (value.length < minLength) {
    missing.push(`${name} must be at least ${minLength} characters`);
  }
  return value;
}

/** Required only in production (payment/upload integrations that are optional in local dev). */
function requiredInProduction(name: string): string {
  const value = Bun.env[name]?.trim() || "";
  if (!value && isProduction) missing.push(`${name} is required in production`);
  return value;
}

const PAYWAY_SANDBOX = "https://checkout-sandbox.payway.com.kh";

export const env = {
  NODE_ENV: Bun.env.NODE_ENV || "development",
  IS_PRODUCTION: isProduction,
  PORT: Number(Bun.env.BACKEND_PORT || Bun.env.PORT || 4000),
  DATABASE_URL: required("DATABASE_URL", "postgres://postgres:postgres@localhost:5432/virithstore"),
  JWT_SECRET: required("JWT_SECRET", "test-only-jwt-secret-not-for-production-use", 32),
  // Shared secret the Next.js server sends to /auth/oauth after NextAuth has verified the provider login.
  OAUTH_SHARED_SECRET: required("OAUTH_SHARED_SECRET", "test-only-oauth-shared-secret-0000", 32),
  TELEGRAM_BOT_TOKEN: Bun.env.TELEGRAM_BOT_TOKEN || "",
  // Order alerts may use their own bot; by default they share the login bot (as delykastore does).
  TELEGRAM_ORDER_BOT_TOKEN: Bun.env.TELEGRAM_ORDER_BOT_TOKEN?.trim() || Bun.env.TELEGRAM_BOT_TOKEN?.trim() || "",
  TELEGRAM_ORDER_CHAT_ID: Bun.env.TELEGRAM_ORDER_CHAT_ID?.trim() || "",
  TELEGRAM_ORDER_WEBHOOK_SECRET: Bun.env.TELEGRAM_ORDER_WEBHOOK_SECRET?.trim() || "",
  // Optional comma-separated Telegram user ids allowed to press order buttons. Empty: anyone in the order chat.
  TELEGRAM_ORDER_ADMIN_IDS: (Bun.env.TELEGRAM_ORDER_ADMIN_IDS || "").split(",").map((id) => id.trim()).filter(Boolean),
  CLOUDINARY_CLOUD_NAME: Bun.env.CLOUDINARY_CLOUD_NAME || "",
  CLOUDINARY_API_KEY: Bun.env.CLOUDINARY_API_KEY || "",
  CLOUDINARY_API_SECRET: Bun.env.CLOUDINARY_API_SECRET || "",
  CORS_ORIGIN: Bun.env.CORS_ORIGIN || "http://localhost:3000",
  // ABA PayWay config. PAYWAY_MERCHANT_KEY is the merchant id and PAYWAY_PUBLIC_KEY is the HMAC secret
  // (legacy names kept so existing deployments keep working).
  PAYWAY_MERCHANT_KEY: requiredInProduction("PAYWAY_MERCHANT_KEY"),
  PAYWAY_PUBLIC_KEY: requiredInProduction("PAYWAY_PUBLIC_KEY"),
  // Endpoints differ between sandbox and production, so production must set them explicitly.
  PAYWAY_API_URL: requiredInProduction("PAYWAY_API_URL") || `${PAYWAY_SANDBOX}/api/payment-gateway/v1/payments/purchase`,
  PAYWAY_CHECK_URL: requiredInProduction("PAYWAY_CHECK_URL") || `${PAYWAY_SANDBOX}/api/payment-gateway/v1/payments/check-transaction-2`,
  // Public URL of the storefront: PayWay return/continue/cancel links point here.
  FRONTEND_URL: (requiredInProduction("FRONTEND_URL") || "http://localhost:3000").replace(/\/$/, ""),
  // Public origin of THIS backend (e.g. https://api.example.com). PayWay posts its payment result here, so it must be
  // reachable from the internet and must not go through a frontend proxy. Falls back to FRONTEND_URL's /api/v1 rewrite.
  API_PUBLIC_URL: (Bun.env.API_PUBLIC_URL || "").replace(/\/(api\/v1)?\/?$/, ""),
  // Aluu top-up provider. Without ALUU_API_KEY, Aluu products can't be sold and paid orders wait for an admin.
  ALUU_API_KEY: Bun.env.ALUU_API_KEY?.trim() || "",
  // HMAC secret Aluu signs its order-status webhooks with.
  ALUU_SECRET_KEY: Bun.env.ALUU_SECRET_KEY?.trim() || "",
  ALUU_API_URL: (Bun.env.ALUU_API_URL?.trim() || "https://aluu.in/api/v.1").replace(/\/$/, ""),
  ALUU_CHECK_URL: Bun.env.ALUU_CHECK_URL?.trim() || "https://aluu.in/api/check/game-check",
  // Optional outbound proxy (http://user:pass@host:port), for when Aluu only accepts a whitelisted IP.
  ALUU_PROXY_URL: Bun.env.ALUU_PROXY_URL?.trim() || "",
  // Outgoing email (admin sign-in codes): Resend (RESEND_API_KEY) or SMTP. Once set, admins must enter an emailed code
  // after their password. MAIL_FROM is the sender, on a domain verified with the provider.
  RESEND_API_KEY: Bun.env.RESEND_API_KEY?.trim() || "",
  SMTP_HOST: Bun.env.SMTP_HOST?.trim() || "",
  SMTP_PORT: Number(Bun.env.SMTP_PORT?.trim() || 587),
  SMTP_USER: Bun.env.SMTP_USER?.trim() || "",
  SMTP_PASS: Bun.env.SMTP_PASS?.trim() || "",
  MAIL_FROM: Bun.env.MAIL_FROM?.trim() || "",
};

if (env.RESEND_API_KEY && !env.MAIL_FROM) missing.push("MAIL_FROM is required with RESEND_API_KEY (an address on your Resend-verified domain)");
if (env.ALUU_API_KEY && !env.ALUU_SECRET_KEY && isProduction) missing.push("ALUU_SECRET_KEY is required when ALUU_API_KEY is set");

if (missing.length > 0) {
  console.error(`Invalid environment configuration:\n${missing.map((m) => `  - ${m}`).join("\n")}`);
  process.exit(1);
}
