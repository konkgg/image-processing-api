import nodemailer from "nodemailer";
import { loadEnv } from "../config/env.js";
import { logger } from "../lib/logger.js";

let transporter: nodemailer.Transporter | null = null;

function getTransporter(): nodemailer.Transporter {
  if (!transporter) {
    const env = loadEnv();
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    });
  }
  return transporter;
}

async function sendMail(to: string, subject: string, text: string, html: string): Promise<void> {
  const env = loadEnv();
  try {
    await getTransporter().sendMail({
      from: env.SMTP_FROM,
      to,
      subject,
      text,
      html,
    });
  } catch (err) {
    logger.error({ err, to, subject }, "Failed to send email");
    throw err;
  }
}

export async function sendVerificationEmail(to: string, token: string): Promise<void> {
  const env = loadEnv();
  const link = `${env.APP_PUBLIC_URL}/api/v1/users/verify-email?token=${encodeURIComponent(token)}`;
  const text = `Verify your email by visiting: ${link}`;
  const html = `<p>Verify your email by clicking <a href="${link}">this link</a>.</p>`;
  await sendMail(to, "Verify your email", text, html);
}

export async function sendPasswordResetEmail(to: string, token: string): Promise<void> {
  const env = loadEnv();
  const link = `${env.APP_PUBLIC_URL}/reset?token=${encodeURIComponent(token)}`;
  const text = `Reset your password by visiting: ${link}\nOr POST /api/v1/users/password/reset with the token and a new password.`;
  const html = `<p>Reset your password by clicking <a href="${link}">this link</a>.</p><p>Or POST <code>/api/v1/users/password/reset</code> with your token and new password.</p>`;
  await sendMail(to, "Password reset", text, html);
}
