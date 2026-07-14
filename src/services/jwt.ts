import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { v4 as uuidv4 } from "uuid";
import { loadEnv } from "../config/env.js";
import { parseDurationToSeconds, sha256 } from "../lib/crypto.js";
import { getRedis } from "../redis/client.js";
import { AppError } from "../lib/errors.js";

export type TokenKind = "access" | "refresh" | "mfa";

export interface AccessClaims extends JWTPayload {
  sub: string;
  email: string;
  typ: "access";
}

export interface RefreshClaims extends JWTPayload {
  sub: string;
  typ: "refresh";
  jti: string;
}

export interface MfaClaims extends JWTPayload {
  sub: string;
  email: string;
  typ: "mfa";
}

function secretFor(kind: TokenKind): Uint8Array {
  const env = loadEnv();
  const map = {
    access: env.JWT_ACCESS_SECRET,
    refresh: env.JWT_REFRESH_SECRET,
    mfa: env.JWT_MFA_SECRET,
  };
  return new TextEncoder().encode(map[kind]);
}

function ttlFor(kind: TokenKind): string {
  const env = loadEnv();
  const map = {
    access: env.JWT_ACCESS_TTL,
    refresh: env.JWT_REFRESH_TTL,
    mfa: env.JWT_MFA_TTL,
  };
  return map[kind];
}

function refreshKey(jti: string): string {
  return `refresh:${sha256(jti)}`;
}

function userRefreshSetKey(userId: string): string {
  return `refresh:user:${userId}`;
}

export async function signAccessToken(userId: string, email: string): Promise<string> {
  return new SignJWT({ email, typ: "access" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(ttlFor("access"))
    .sign(secretFor("access"));
}

export async function signMfaToken(userId: string, email: string): Promise<string> {
  return new SignJWT({ email, typ: "mfa" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(ttlFor("mfa"))
    .sign(secretFor("mfa"));
}

export async function signRefreshToken(userId: string): Promise<{ token: string; jti: string }> {
  const jti = uuidv4();
  const env = loadEnv();
  const ttlSec = parseDurationToSeconds(env.JWT_REFRESH_TTL);
  const token = await new SignJWT({ typ: "refresh" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(env.JWT_REFRESH_TTL)
    .sign(secretFor("refresh"));

  const redis = getRedis();
  const key = refreshKey(jti);
  const pipeline = redis.multi();
  pipeline.set(key, userId, "EX", ttlSec);
  pipeline.sadd(userRefreshSetKey(userId), key);
  pipeline.expire(userRefreshSetKey(userId), ttlSec);
  await pipeline.exec();
  return { token, jti };
}

export async function verifyAccessToken(token: string): Promise<AccessClaims> {
  const { payload } = await jwtVerify(token, secretFor("access"));
  if (payload.typ !== "access" || !payload.sub || typeof payload.email !== "string") {
    throw new AppError("INVALID_TOKEN", "Invalid access token", 401);
  }
  return payload as AccessClaims;
}

export async function verifyMfaToken(token: string): Promise<MfaClaims> {
  const { payload } = await jwtVerify(token, secretFor("mfa"));
  if (payload.typ !== "mfa" || !payload.sub || typeof payload.email !== "string") {
    throw new AppError("INVALID_TOKEN", "Invalid MFA token", 401);
  }
  return payload as MfaClaims;
}

/**
 * Atomically consumes a refresh token (GET + DEL).
 * Reuse of an already-revoked JTI revokes all sessions for that user.
 */
export async function consumeRefreshToken(token: string): Promise<RefreshClaims> {
  const { payload } = await jwtVerify(token, secretFor("refresh"));
  if (payload.typ !== "refresh" || !payload.sub || !payload.jti) {
    throw new AppError("INVALID_TOKEN", "Invalid refresh token", 401);
  }

  const redis = getRedis();
  const key = refreshKey(payload.jti);
  const lua = `
    local v = redis.call('GET', KEYS[1])
    if not v then
      return false
    end
    redis.call('DEL', KEYS[1])
    return v
  `;
  const stored = (await redis.eval(lua, 1, key)) as string | null;
  if (!stored) {
    // Possible reuse — revoke everything for this subject
    await revokeAllRefreshTokensForUser(payload.sub);
    throw new AppError("INVALID_TOKEN", "Refresh token revoked or reused", 401);
  }
  if (stored !== payload.sub) {
    throw new AppError("INVALID_TOKEN", "Refresh token revoked or expired", 401);
  }

  await redis.srem(userRefreshSetKey(payload.sub), key);
  return payload as RefreshClaims;
}

/** Non-consuming check (logout / introspection). Prefer consumeRefreshToken for rotation. */
export async function verifyRefreshToken(token: string): Promise<RefreshClaims> {
  const { payload } = await jwtVerify(token, secretFor("refresh"));
  if (payload.typ !== "refresh" || !payload.sub || !payload.jti) {
    throw new AppError("INVALID_TOKEN", "Invalid refresh token", 401);
  }
  const redis = getRedis();
  const stored = await redis.get(refreshKey(payload.jti));
  if (!stored || stored !== payload.sub) {
    throw new AppError("INVALID_TOKEN", "Refresh token revoked or expired", 401);
  }
  return payload as RefreshClaims;
}

export async function revokeRefreshToken(jti: string, userId?: string): Promise<void> {
  const redis = getRedis();
  const key = refreshKey(jti);
  await redis.del(key);
  if (userId) {
    await redis.srem(userRefreshSetKey(userId), key);
  }
}

export async function revokeAllRefreshTokensForUser(userId: string): Promise<void> {
  const redis = getRedis();
  const setKey = userRefreshSetKey(userId);
  const keys = await redis.smembers(setKey);
  if (keys.length > 0) {
    await redis.del(...keys, setKey);
  } else {
    await redis.del(setKey);
  }
}

export async function issueTokenPair(userId: string, email: string) {
  const [accessToken, refresh] = await Promise.all([
    signAccessToken(userId, email),
    signRefreshToken(userId),
  ]);
  return { accessToken, refreshToken: refresh.token };
}
