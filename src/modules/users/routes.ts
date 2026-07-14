import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import bcrypt from "bcrypt";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client.js";
import { users } from "../../db/schema.js";
import { AppError, toErrorBody } from "../../lib/errors.js";
import {
  createEmailToken,
  consumeEmailToken,
  verifyEmailWithToken,
} from "../../services/email-tokens.js";
import { sendVerificationEmail, sendPasswordResetEmail } from "../../services/mail.js";
import { revokeAllRefreshTokensForUser } from "../../services/jwt.js";
import { requireAuth, type AuthVariables } from "../../middleware/auth.js";

const tokenBodySchema = z.object({
  token: z.string().min(1),
});

const resetSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(8).max(128),
});

const forgotSchema = z.object({
  email: z.string().email(),
});

export const userRoutes = new Hono<{ Variables: AuthVariables }>();

userRoutes.get("/me", requireAuth, async (c) => {
  const claims = c.get("user");
  const db = getDb();
  const user = await db.query.users.findFirst({ where: eq(users.id, claims.sub) });
  if (!user) {
    return c.json(toErrorBody(new AppError("USER_NOT_FOUND", "User not found", 404)), 404);
  }
  return c.json({
    id: user.id,
    email: user.email,
    emailVerified: Boolean(user.emailVerifiedAt),
    totpEnabled: user.totpEnabled,
    createdAt: user.createdAt,
  });
});

userRoutes.post("/verify-email", zValidator("json", tokenBodySchema), async (c) => {
  const { token } = c.req.valid("json");
  await verifyEmailWithToken(token);
  return c.json({ message: "Email verified" });
});

userRoutes.get("/verify-email", async (c) => {
  const token = c.req.query("token");
  if (!token) {
    throw new AppError("INVALID_TOKEN", "Missing token", 400);
  }
  await verifyEmailWithToken(token);
  return c.json({ message: "Email verified" });
});

const resendSchema = z.object({
  email: z.string().email(),
});

userRoutes.post("/resend-verification", zValidator("json", resendSchema), async (c) => {
  const { email } = c.req.valid("json");
  const db = getDb();
  const user = await db.query.users.findFirst({
    where: eq(users.email, email.toLowerCase()),
  });
  // Avoid account enumeration — always succeed
  if (user && !user.emailVerifiedAt) {
    const token = await createEmailToken(user.id, "verify");
    await sendVerificationEmail(user.email, token);
  }
  return c.json({ message: "If that email needs verification, a link was sent" });
});

userRoutes.post("/password/forgot", zValidator("json", forgotSchema), async (c) => {
  const { email } = c.req.valid("json");
  const db = getDb();
  const user = await db.query.users.findFirst({
    where: eq(users.email, email.toLowerCase()),
  });
  // Always return success to avoid email enumeration
  if (user) {
    const token = await createEmailToken(user.id, "reset", 1);
    await sendPasswordResetEmail(user.email, token);
  }
  return c.json({ message: "If that email exists, a reset link was sent" });
});

userRoutes.post("/password/reset", zValidator("json", resetSchema), async (c) => {
  const { token, password } = c.req.valid("json");
  const { userId } = await consumeEmailToken(token, "reset");
  const passwordHash = await bcrypt.hash(password, 12);
  const db = getDb();
  await db
    .update(users)
    .set({ passwordHash, updatedAt: new Date() })
    .where(eq(users.id, userId));
  await revokeAllRefreshTokensForUser(userId);
  return c.json({ message: "Password updated" });
});
