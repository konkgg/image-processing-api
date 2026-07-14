import { and, eq, isNull, gt } from "drizzle-orm";
import { getDb } from "../db/client.js";
import { emailTokens, users } from "../db/schema.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { AppError } from "../lib/errors.js";

export type EmailTokenType = "verify" | "reset";

export async function createEmailToken(
  userId: string,
  type: EmailTokenType,
  hours = 24,
): Promise<string> {
  const token = randomToken();
  const db = getDb();

  // Invalidate prior unused tokens of the same type for this user
  await db
    .update(emailTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(emailTokens.userId, userId),
        eq(emailTokens.type, type),
        isNull(emailTokens.usedAt),
      ),
    );

  await db.insert(emailTokens).values({
    userId,
    type,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000),
  });
  return token;
}

export async function consumeEmailToken(
  token: string,
  type: EmailTokenType,
): Promise<{ userId: string; tokenId: string }> {
  const db = getDb();
  const row = await db.query.emailTokens.findFirst({
    where: and(
      eq(emailTokens.tokenHash, sha256(token)),
      eq(emailTokens.type, type),
      isNull(emailTokens.usedAt),
      gt(emailTokens.expiresAt, new Date()),
    ),
  });
  if (!row) {
    throw new AppError(
      "INVALID_TOKEN",
      type === "verify"
        ? "Invalid or expired verification token"
        : "Invalid or expired reset token",
      400,
    );
  }
  await db.update(emailTokens).set({ usedAt: new Date() }).where(eq(emailTokens.id, row.id));
  return { userId: row.userId, tokenId: row.id };
}

export async function verifyEmailWithToken(token: string): Promise<void> {
  const { userId } = await consumeEmailToken(token, "verify");
  const db = getDb();
  await db
    .update(users)
    .set({ emailVerifiedAt: new Date(), updatedAt: new Date() })
    .where(eq(users.id, userId));
}
