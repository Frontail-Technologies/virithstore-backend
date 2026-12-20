import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { users, type User } from "../../db/schema/users";
import { httpError } from "../../libs/http-error";
import { isMailConfigured, sendMail } from "../../libs/mailer";

/**
 * Second step for admin password sign-ins: a 6-digit code emailed to the admin, valid for 10 minutes and usable once.
 * It applies only when email is configured (SMTP_HOST), so a server without email can't lock its admins out.
 */
const CODE_TTL_MS = 10 * 60_000;
const RESEND_AFTER_MS = 60_000;

export const adminOtpEnabled = isMailConfigured;

const sameCode = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** Emails a fresh code (at most once a minute) and stops the sign-in until the admin enters it. */
export async function requireAdminOtp(user: User): Promise<never> {
  const sentRecently = user.adminLoginOtpExpiry && user.adminLoginOtpExpiry.getTime() - Date.now() > CODE_TTL_MS - RESEND_AFTER_MS;
  if (!sentRecently) {
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
    await db.update(users).set({ adminLoginOtp: code, adminLoginOtpExpiry: new Date(Date.now() + CODE_TTL_MS) }).where(eq(users.id, user.id));
    try {
      await sendMail({
        to: user.email!,
        subject: "Your DDUSTORE admin sign-in code",
        text: `Your admin sign-in code is ${code}. It expires in 10 minutes.\n\nIf you didn't try to sign in, change your password now.`,
      });
    } catch (error) {
      console.error("Admin sign-in code email failed:", error instanceof Error ? error.message : error);
      throw httpError("Could not send the sign-in code email. Check the server's SMTP settings.", 503, "MAIL_FAILED");
    }
  }
  throw httpError("AdminOTPRequired: enter the code we emailed you", 401, "ADMIN_OTP_REQUIRED");
}

/** True when the code matches the one emailed and hasn't expired; a used code is cleared. */
export async function consumeAdminOtp(user: User, code: string) {
  const valid = Boolean(user.adminLoginOtp) && !!user.adminLoginOtpExpiry && user.adminLoginOtpExpiry.getTime() > Date.now()
    && sameCode(user.adminLoginOtp!, code);
  if (valid) await db.update(users).set({ adminLoginOtp: null, adminLoginOtpExpiry: null }).where(eq(users.id, user.id));
  return valid;
}
