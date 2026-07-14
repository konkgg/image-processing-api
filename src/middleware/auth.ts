import { createMiddleware } from "hono/factory";
import { eq } from "drizzle-orm";
import { verifyAccessToken, type AccessClaims } from "../services/jwt.js";
import { getDb } from "../db/client.js";
import { users } from "../db/schema.js";
import { AppError, isAppError, toErrorBody } from "../lib/errors.js";

export type AuthVariables = {
  user: AccessClaims;
};

export const requireAuth = createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
  const header = c.req.header("authorization");
  if (!header?.startsWith("Bearer ")) {
    return c.json(toErrorBody(new AppError("UNAUTHORIZED", "Missing bearer token", 401)), 401);
  }
  const token = header.slice("Bearer ".length).trim();
  try {
    const claims = await verifyAccessToken(token);
    c.set("user", claims);
    await next();
  } catch (err) {
    if (isAppError(err)) {
      return c.json(toErrorBody(err), err.status as 401);
    }
    return c.json(toErrorBody(new AppError("UNAUTHORIZED", "Invalid token", 401)), 401);
  }
});

export const requireVerifiedEmail = createMiddleware<{ Variables: AuthVariables }>(
  async (c, next) => {
    const claims = c.get("user");
    const db = getDb();
    const user = await db.query.users.findFirst({ where: eq(users.id, claims.sub) });
    if (!user) {
      return c.json(toErrorBody(new AppError("USER_NOT_FOUND", "User not found", 401)), 401);
    }
    if (!user.emailVerifiedAt) {
      return c.json(
        toErrorBody(
          new AppError("EMAIL_NOT_VERIFIED", "Verify your email before using this resource", 403),
        ),
        403,
      );
    }
    await next();
  },
);
