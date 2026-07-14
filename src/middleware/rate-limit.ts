import { createMiddleware } from "hono/factory";
import { loadEnv } from "../config/env.js";
import { getRedis } from "../redis/client.js";
import { AppError, toErrorBody } from "../lib/errors.js";
import type { RequestIdVariables } from "./request-id.js";
import type { AuthVariables } from "./auth.js";

function clientIp(c: { req: { header: (name: string) => string | undefined } }): string {
  const env = loadEnv();
  if (env.TRUST_PROXY) {
    // Traefik appends the real client as the left-most hop when trusted
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  return c.req.header("x-real-ip")?.trim() || "unknown";
}

async function enforceLimit(
  key: string,
  max: number,
  windowMs: number,
): Promise<{ limited: boolean; retryAfterSec: number }> {
  try {
    const redis = getRedis();
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.pexpire(key, windowMs);
    }
    if (count > max) {
      const ttl = await redis.pttl(key);
      return { limited: true, retryAfterSec: Math.max(1, Math.ceil(ttl / 1000)) };
    }
    return { limited: false, retryAfterSec: 0 };
  } catch {
    throw new AppError("RATE_LIMIT_UNAVAILABLE", "Rate limiter unavailable", 503);
  }
}

export const rateLimitMiddleware = createMiddleware<{ Variables: RequestIdVariables }>(
  async (c, next) => {
    const env = loadEnv();
    const ip = clientIp(c);
    const path = c.req.path;
    const method = c.req.method;

    let bucket = "api";
    let max = env.RATE_LIMIT_MAX;
    if (path.startsWith("/api/v1/auth")) {
      bucket = "auth";
      max = env.RATE_LIMIT_AUTH_MAX;
    } else if (
      path.startsWith("/api/v1/images") &&
      (method === "POST" || method === "DELETE")
    ) {
      bucket = "images";
      max = env.RATE_LIMIT_IMAGE_MAX;
    }

    const { limited, retryAfterSec } = await enforceLimit(
      `rl:${bucket}:${ip}`,
      max,
      env.RATE_LIMIT_WINDOW_MS,
    );
    if (limited) {
      c.header("Retry-After", String(retryAfterSec));
      return c.json(
        toErrorBody(new AppError("RATE_LIMITED", "Too many requests", 429)),
        429,
      );
    }
    await next();
  },
);

/** Optional per-user image mutation limiter (applied after auth). */
export const userImageRateLimit = createMiddleware<{
  Variables: RequestIdVariables & AuthVariables;
}>(async (c, next) => {
  const env = loadEnv();
  const user = c.get("user");
  if (!user?.sub) {
    await next();
    return;
  }
  const method = c.req.method;
  if (method !== "POST" && method !== "DELETE") {
    await next();
    return;
  }
  const { limited, retryAfterSec } = await enforceLimit(
    `rl:user-images:${user.sub}`,
    env.RATE_LIMIT_IMAGE_MAX,
    env.RATE_LIMIT_WINDOW_MS,
  );
  if (limited) {
    c.header("Retry-After", String(retryAfterSec));
    return c.json(toErrorBody(new AppError("RATE_LIMITED", "Too many requests", 429)), 429);
  }
  await next();
});
