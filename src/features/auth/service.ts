import { eq } from "drizzle-orm";
import { env } from "../../config/env";
import { db } from "../../db/client";
import { users, type User } from "../../db/schema/users";
import { badRequest, forbidden, httpError, unauthorized } from "../../libs/http-error";
import { generateReferralCode } from "../../libs/ids";
import { signAccessToken } from "../../libs/jwt";
import { hashPassword, verifyPassword } from "../../libs/password";
import { verifyTelegramLogin } from "../../libs/telegram";
import { toAuthUser } from "./mappers";
import { adminOtpEnabled, consumeAdminOtp, requireAdminOtp } from "./admin-otp";
import type { Login, OAuthLogin, Register, TelegramLogin } from "./model";

function issueSession(user: User) {
  const token = signAccessToken({
    userId: user.id,
    role: user.role,
    email: user.email || undefined,
    telegramId: user.telegramId || undefined,
  });
  return { user: toAuthUser(user), token };
}

function assertUsable(user: User) {
  if (user.isBlocked) throw forbidden("Account is blocked");
  if (user.isDeleted) throw forbidden("Account is deleted");
}

/** The user who owns a referral code, if the code is valid. */
async function findReferrerId(code?: string): Promise<string | undefined> {
  if (!code) return undefined;
  const [referrer] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.referralCode, code.trim().toUpperCase()))
    .limit(1);
  return referrer?.id;
}

/** Older accounts may not have a referral code yet; one is created on their next login. */
async function ensureReferralCode(user: User): Promise<User> {
  if (user.referralCode) return user;
  const referralCode = generateReferralCode();
  await db.update(users).set({ referralCode }).where(eq(users.id, user.id));
  return { ...user, referralCode };
}

export async function register({ email, password, name, referralCode }: Register) {
  const normalizedEmail = email.toLowerCase();
  const [existing, referredBy, hashedPassword] = await Promise.all([
    db.select({ id: users.id }).from(users).where(eq(users.email, normalizedEmail)).limit(1),
    findReferrerId(referralCode),
    hashPassword(password),
  ]);
  if (existing.length > 0) throw badRequest("Email already registered");

  const [user] = await db
    .insert(users)
    .values({
      email: normalizedEmail,
      password: hashedPassword,
      name: name || normalizedEmail.split("@")[0],
      authProvider: "email",
      role: "user",
      referralCode: generateReferralCode(),
      referredBy,
      walletPoints: 0,
      isVerified: true,
    })
    .returning();

  return issueSession(user);
}

/**
 * Failed sign-ins are counted per account, not only per IP: the IP limiter reads X-Forwarded-For, which a client can
 * change on every request, so it alone would not stop password guessing against the admin account.
 */
const MAX_FAILED_LOGINS = 10;
const LOGIN_LOCK_MS = 15 * 60_000;
const failedLogins = new Map<string, { count: number; firstAt: number }>();

function assertNotLocked(key: string) {
  const entry = failedLogins.get(key);
  if (!entry) return;
  if (Date.now() - entry.firstAt > LOGIN_LOCK_MS) {
    failedLogins.delete(key);
    return;
  }
  if (entry.count >= MAX_FAILED_LOGINS) {
    const minutes = Math.ceil((entry.firstAt + LOGIN_LOCK_MS - Date.now()) / 60_000);
    throw httpError(`Too many failed sign-ins. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`, 429, "RATE_LIMITED");
  }
}

function recordFailedLogin(key: string) {
  const now = Date.now();
  const entry = failedLogins.get(key);
  if (!entry || now - entry.firstAt > LOGIN_LOCK_MS) failedLogins.set(key, { count: 1, firstAt: now });
  else entry.count += 1;
  if (failedLogins.size > 10_000) for (const [k, e] of failedLogins) if (now - e.firstAt > LOGIN_LOCK_MS) failedLogins.delete(k);
}

export async function login({ email, password, otp }: Login) {
  const key = email.trim().toLowerCase();
  assertNotLocked(key);
  const [user] = await db.select().from(users).where(eq(users.email, key)).limit(1);
  if (!user?.password) {
    recordFailedLogin(key);
    throw unauthorized("Invalid email or password");
  }
  assertUsable(user);
  if (!(await verifyPassword(password, user.password))) {
    recordFailedLogin(key);
    throw unauthorized("Invalid email or password");
  }
  failedLogins.delete(key);

  // Admins confirm with a code emailed to them (when the server can send email). A wrong code counts as a failed try.
  if (user.role === "admin" && adminOtpEnabled()) {
    const supplied = otp?.trim();
    if (!supplied || supplied === "undefined" || supplied === "null") await requireAdminOtp(user);
    else if (!(await consumeAdminOtp(user, supplied))) {
      recordFailedLogin(key);
      throw httpError("AdminOTPInvalid: the code is wrong or has expired", 401, "ADMIN_OTP_INVALID");
    }
  }

  return issueSession(await ensureReferralCode(user));
}

export async function loginWithTelegram(data: TelegramLogin) {
  if (!env.TELEGRAM_BOT_TOKEN) throw httpError("Telegram login is not configured", 503);

  const verdict = verifyTelegramLogin(data, env.TELEGRAM_BOT_TOKEN);
  if (verdict === "bad-signature") throw unauthorized("Invalid Telegram hash verification");
  if (verdict === "expired") throw unauthorized("Telegram login has expired");

  const [existing] = await db.select().from(users).where(eq(users.telegramId, data.id)).limit(1);
  if (existing) {
    assertUsable(existing);
    return issueSession(await ensureReferralCode(existing));
  }

  const displayName = [data.first_name, data.last_name].filter(Boolean).join(" ");
  const [user] = await db
    .insert(users)
    .values({
      telegramId: data.id,
      name: displayName || data.username || `TG_${data.id}`,
      image: data.photo_url || null,
      authProvider: "telegram",
      role: "user",
      referralCode: generateReferralCode(),
      referredBy: await findReferrerId(data.referralCode),
      walletPoints: 0,
      isVerified: true,
    })
    .returning();
  return issueSession(user);
}

/** Called by the Next.js server only (shared-secret protected at the route). Creates or refreshes the user. */
export async function loginWithOAuth(data: OAuthLogin) {
  const email = data.email.toLowerCase();
  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);

  if (!existing) {
    const [user] = await db
      .insert(users)
      .values({
        email,
        name: data.name || email.split("@")[0],
        image: data.image || null,
        authProvider: data.provider ?? "google",
        role: "user",
        referralCode: generateReferralCode(),
        referredBy: await findReferrerId(data.referralCode),
        walletPoints: 0,
        isVerified: true,
      })
      .returning();
    return issueSession(user);
  }

  assertUsable(existing);
  const [user] = await db
    .update(users)
    .set({
      updatedAt: new Date(),
      ...(data.name && { name: data.name }),
      ...(data.image && { image: data.image }),
      ...(!existing.referralCode && { referralCode: generateReferralCode() }),
    })
    .where(eq(users.id, existing.id))
    .returning();
  return issueSession(user);
}
