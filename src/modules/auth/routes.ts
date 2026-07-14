import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import bcrypt from "bcrypt";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client.js";
import { users } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { createEmailToken } from "../../services/email-tokens.js";
import {
  issueTokenPair,
  consumeRefreshToken,
  verifyRefreshToken,
  revokeRefreshToken,
  revokeAllRefreshTokensForUser,
  signMfaToken,
  verifyMfaToken,
} from "../../services/jwt.js";
import {
  generateTotpSecret,
  buildOtpauthUri,
  storePendingTotpSetup,
  consumePendingTotpSetup,
  verifyTotp,
  encryptTotpSecret,
  decryptTotpSecret,
} from "../../services/totp.js";
import { sendVerificationEmail } from "../../services/mail.js";
import { requireAuth, type AuthVariables } from "../../middleware/auth.js";

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

const mfaVerifySchema = z.object({
  mfaToken: z.string().min(1),
  code: z.string().length(6),
});

const totpCodeSchema = z.object({
  code: z.string().length(6),
});

const disable2faSchema = z.object({
  code: z.string().length(6),
  password: z.string().min(1),
});

function assertEmailVerified(user: { emailVerifiedAt: Date | null }): void {
  if (!user.emailVerifiedAt) {
    throw new AppError(
      "EMAIL_NOT_VERIFIED",
      "Verify your email before signing in",
      403,
    );
  }
}

export const authRoutes = new Hono<{ Variables: AuthVariables }>();

authRoutes.post("/register", zValidator("json", registerSchema), async (c) => {
  const { email, password } = c.req.valid("json");
  const db = getDb();
  const existing = await db.query.users.findFirst({
    where: eq(users.email, email.toLowerCase()),
  });
  if (existing) {
    throw new AppError("EMAIL_TAKEN", "Email already registered", 409);
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const [user] = await db
    .insert(users)
    .values({ email: email.toLowerCase(), passwordHash })
    .returning();

  const verifyToken = await createEmailToken(user!.id, "verify");
  try {
    await sendVerificationEmail(user!.email, verifyToken);
  } catch {
    // Account exists; client can resend verification after login attempt
  }

  return c.json(
    {
      user: { id: user!.id, email: user!.email, emailVerified: false },
      message: "Registered. Check your email to verify.",
    },
    201,
  );
});

authRoutes.post("/login", zValidator("json", loginSchema), async (c) => {
  const { email, password } = c.req.valid("json");
  const db = getDb();
  const user = await db.query.users.findFirst({
    where: eq(users.email, email.toLowerCase()),
  });
  if (!user) {
    throw new AppError("INVALID_CREDENTIALS", "Invalid email or password", 401);
  }
  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    throw new AppError("INVALID_CREDENTIALS", "Invalid email or password", 401);
  }
  assertEmailVerified(user);

  if (user.totpEnabled) {
    const mfaToken = await signMfaToken(user.id, user.email);
    return c.json({ mfaRequired: true, mfaToken });
  }
  const tokens = await issueTokenPair(user.id, user.email);
  return c.json({
    mfaRequired: false,
    ...tokens,
    user: {
      id: user.id,
      email: user.email,
      emailVerified: true,
      totpEnabled: user.totpEnabled,
    },
  });
});

authRoutes.post("/mfa/verify", zValidator("json", mfaVerifySchema), async (c) => {
  const { mfaToken, code } = c.req.valid("json");
  const claims = await verifyMfaToken(mfaToken);
  const db = getDb();
  const user = await db.query.users.findFirst({ where: eq(users.id, claims.sub) });
  if (!user?.totpEnabled || !user.totpSecretEncrypted) {
    throw new AppError("MFA_NOT_ENABLED", "2FA is not enabled for this account", 400);
  }
  assertEmailVerified(user);
  const secret = decryptTotpSecret(user.totpSecretEncrypted);
  if (!verifyTotp(code, secret)) {
    throw new AppError("INVALID_TOTP", "Invalid authenticator code", 401);
  }
  const tokens = await issueTokenPair(user.id, user.email);
  return c.json({
    ...tokens,
    user: {
      id: user.id,
      email: user.email,
      emailVerified: true,
      totpEnabled: true,
    },
  });
});

authRoutes.post("/refresh", zValidator("json", refreshSchema), async (c) => {
  const { refreshToken } = c.req.valid("json");
  const claims = await consumeRefreshToken(refreshToken);
  const db = getDb();
  const user = await db.query.users.findFirst({ where: eq(users.id, claims.sub) });
  if (!user) {
    throw new AppError("USER_NOT_FOUND", "User not found", 401);
  }
  assertEmailVerified(user);
  const tokens = await issueTokenPair(user.id, user.email);
  return c.json(tokens);
});

authRoutes.post("/logout", zValidator("json", refreshSchema), async (c) => {
  const { refreshToken } = c.req.valid("json");
  try {
    const claims = await verifyRefreshToken(refreshToken);
    await revokeRefreshToken(claims.jti!, claims.sub);
  } catch {
    // already invalid — treat as success
  }
  return c.json({ message: "Logged out" });
});

authRoutes.post("/2fa/setup", requireAuth, async (c) => {
  const claims = c.get("user");
  const db = getDb();
  const user = await db.query.users.findFirst({ where: eq(users.id, claims.sub) });
  if (!user) throw new AppError("USER_NOT_FOUND", "User not found", 404);
  if (user.totpEnabled) {
    throw new AppError("TOTP_ALREADY_ENABLED", "2FA is already enabled", 400);
  }
  const secret = generateTotpSecret();
  await storePendingTotpSetup(user.id, secret);
  const otpauthUrl = buildOtpauthUri(user.email, secret);
  // otpauth URL is sufficient for authenticator apps; avoid echoing raw secret
  return c.json({ otpauthUrl });
});

authRoutes.post("/2fa/enable", requireAuth, zValidator("json", totpCodeSchema), async (c) => {
  const claims = c.get("user");
  const { code } = c.req.valid("json");
  const secret = await consumePendingTotpSetup(claims.sub);
  if (!verifyTotp(code, secret)) {
    throw new AppError("INVALID_TOTP", "Invalid authenticator code; run setup again", 400);
  }
  const db = getDb();
  await db
    .update(users)
    .set({
      totpSecretEncrypted: encryptTotpSecret(secret),
      totpEnabled: true,
      updatedAt: new Date(),
    })
    .where(eq(users.id, claims.sub));
  return c.json({ message: "2FA enabled" });
});

authRoutes.post("/2fa/disable", requireAuth, zValidator("json", disable2faSchema), async (c) => {
  const claims = c.get("user");
  const { code, password } = c.req.valid("json");
  const db = getDb();
  const user = await db.query.users.findFirst({ where: eq(users.id, claims.sub) });
  if (!user?.totpEnabled || !user.totpSecretEncrypted) {
    throw new AppError("TOTP_NOT_ENABLED", "2FA is not enabled", 400);
  }
  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) throw new AppError("INVALID_CREDENTIALS", "Invalid password", 401);
  const secret = decryptTotpSecret(user.totpSecretEncrypted);
  if (!verifyTotp(code, secret)) {
    throw new AppError("INVALID_TOTP", "Invalid authenticator code", 401);
  }
  await db
    .update(users)
    .set({
      totpEnabled: false,
      totpSecretEncrypted: null,
      updatedAt: new Date(),
    })
    .where(eq(users.id, user.id));
  await revokeAllRefreshTokensForUser(user.id);
  return c.json({ message: "2FA disabled" });
});
