import nodemailer from "nodemailer";
import { env } from "../config/env";

/**
 * Outgoing email: through Resend's API when RESEND_API_KEY is set, otherwise SMTP (SMTP_HOST…). MAIL_FROM must be an
 * address on a domain verified in Resend, e.g. "DDUSTORE <no-reply@ddustore.com>".
 */
export const isMailConfigured = () => Boolean(env.RESEND_API_KEY || env.SMTP_HOST);

let transporter: ReturnType<typeof nodemailer.createTransport> | null = null;
function getTransporter() {
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    ...(env.SMTP_USER && { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } }),
  });
  return transporter;
}

type Mail = { to: string; subject: string; text: string; html?: string };

async function sendWithResend(mail: Mail) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [mail.to], subject: mail.subject, text: mail.text, ...(mail.html && { html: mail.html }) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(`Resend ${response.status}: ${body?.message || response.statusText}`);
  }
}

export async function sendMail(mail: Mail) {
  if (env.RESEND_API_KEY) return sendWithResend(mail);
  await getTransporter().sendMail({ from: env.MAIL_FROM || env.SMTP_USER, ...mail });
}
