import { authenticator } from "otplib";
import { loadEnv } from "../config/env.js";
import { encryptAesGcm, decryptAesGcm } from "../lib/crypto.js";
import { getRedis } from "../redis/client.js";
import { AppError } from "../lib/errors.js";

const SETUP_TTL_SEC = 600;

export function generateTotpSecret(): string {
  return authenticator.generateSecret();
}

export function buildOtpauthUri(email: string, secret: string): string {
  const env = loadEnv();
  return authenticator.keyuri(email, env.TOTP_ISSUER, secret);
}

export function verifyTotp(token: string, secret: string): boolean {
  return authenticator.verify({ token, secret });
}

export function encryptTotpSecret(secret: string): string {
  const env = loadEnv();
  return encryptAesGcm(secret, env.TOTP_ENCRYPTION_KEY);
}

export function decryptTotpSecret(encrypted: string): string {
  const env = loadEnv();
  return decryptAesGcm(encrypted, env.TOTP_ENCRYPTION_KEY);
}

export async function storePendingTotpSetup(userId: string, secret: string): Promise<void> {
  const env = loadEnv();
  const encrypted = encryptAesGcm(secret, env.TOTP_ENCRYPTION_KEY);
  await getRedis().set(`totp:setup:${userId}`, encrypted, "EX", SETUP_TTL_SEC);
}

export async function consumePendingTotpSetup(userId: string): Promise<string> {
  const env = loadEnv();
  const redis = getRedis();
  const encrypted = await redis.get(`totp:setup:${userId}`);
  if (!encrypted) {
    throw new AppError("TOTP_SETUP_EXPIRED", "2FA setup expired; start again", 400);
  }
  await redis.del(`totp:setup:${userId}`);
  return decryptAesGcm(encrypted, env.TOTP_ENCRYPTION_KEY);
}
