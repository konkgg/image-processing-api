import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/redis/client.js", () => ({
  getRedis: () => ({
    incr: async () => 1,
    pexpire: async () => 1,
    pttl: async () => 60_000,
    multi: () => ({
      set: () => undefined,
      sadd: () => undefined,
      expire: () => undefined,
      exec: async () => [],
    }),
    eval: async () => null,
    get: async () => null,
    del: async () => 1,
    srem: async () => 1,
    smembers: async () => [],
    ping: async () => "PONG",
  }),
  connectRedis: async () => undefined,
  closeRedis: async () => undefined,
}));

import { resetEnvCache, loadEnv } from "../src/config/env.js";
import {
  sha256,
  encryptAesGcm,
  decryptAesGcm,
  parseDurationToSeconds,
} from "../src/lib/crypto.js";
import {
  generateTotpSecret,
  buildOtpauthUri,
  verifyTotp,
  encryptTotpSecret,
  decryptTotpSecret,
} from "../src/services/totp.js";
import { authenticator } from "otplib";
import {
  transformImage,
  assertAllowedMime,
  createPreview,
  readMeta,
  mimeForFormat,
} from "../src/services/imaging.js";
import {
  transformSchema,
  imageIdParamSchema,
  listImagesQuerySchema,
} from "../src/modules/images/schemas.js";
import { createApp } from "../src/app.js";
import { signAccessToken } from "../src/services/jwt.js";
import sharp from "sharp";
import { AppError } from "../src/lib/errors.js";

export const testEnv = {
  NODE_ENV: "test",
  PORT: "3000",
  APP_PUBLIC_URL: "http://localhost",
  LOG_LEVEL: "error",
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  JWT_MFA_SECRET: "c".repeat(32),
  JWT_ACCESS_TTL: "15m",
  JWT_REFRESH_TTL: "7d",
  JWT_MFA_TTL: "5m",
  TOTP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  TOTP_ISSUER: "TestAPI",
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/image_api",
  REDIS_URL: "redis://localhost:6379",
  S3_ENDPOINT: "http://localhost:9000",
  S3_REGION: "us-east-1",
  S3_ACCESS_KEY: "minioadmin",
  S3_SECRET_KEY: "minioadmin",
  S3_BUCKET: "images",
  S3_FORCE_PATH_STYLE: "true",
  SMTP_HOST: "localhost",
  SMTP_PORT: "1025",
  SMTP_USER: "",
  SMTP_PASS: "",
  SMTP_FROM: "noreply@test.local",
  SMTP_SECURE: "false",
  CORS_ORIGINS: "http://localhost",
  MAX_UPLOAD_BYTES: "10485760",
  PREVIEW_MAX_EDGE: "256",
  MAX_IMAGE_PIXELS: "16777216",
  MAX_IMAGE_DIMENSION: "8192",
  MAX_ANIMATED_FRAMES: "100",
  SHARP_CONCURRENCY: "1",
  RATE_LIMIT_WINDOW_MS: "60000",
  RATE_LIMIT_MAX: "100",
  RATE_LIMIT_AUTH_MAX: "20",
  RATE_LIMIT_IMAGE_MAX: "30",
  TRUST_PROXY: "false",
};

beforeEach(() => {
  resetEnvCache();
  Object.assign(process.env, testEnv);
  loadEnv(process.env);
});

describe("crypto", () => {
  it("hashes with sha256", () => {
    expect(sha256("hello")).toHaveLength(64);
  });

  it("round-trips AES-GCM", () => {
    const key = testEnv.TOTP_ENCRYPTION_KEY;
    const enc = encryptAesGcm("secret-value", key);
    expect(decryptAesGcm(enc, key)).toBe("secret-value");
  });

  it("parses durations", () => {
    expect(parseDurationToSeconds("15m")).toBe(900);
    expect(parseDurationToSeconds("7d")).toBe(604800);
  });
});

describe("totp", () => {
  it("generates and verifies codes", () => {
    const secret = generateTotpSecret();
    const uri = buildOtpauthUri("user@example.com", secret);
    expect(uri).toContain("otpauth://");
    const code = authenticator.generate(secret);
    expect(verifyTotp(code, secret)).toBe(true);
  });

  it("encrypts secrets at rest", () => {
    const secret = generateTotpSecret();
    const enc = encryptTotpSecret(secret);
    expect(decryptTotpSecret(enc)).toBe(secret);
  });
});

describe("imaging", () => {
  it("rejects unsupported mime", () => {
    expect(() => assertAllowedMime("application/pdf")).toThrow(AppError);
  });

  it("detects format from content not client headers", async () => {
    const buffer = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();

    const meta = await readMeta(buffer);
    expect(meta.format).toBe("png");
    expect(mimeForFormat(meta.format)).toBe("image/png");
  });

  it("rejects non-image buffers", async () => {
    await expect(readMeta(Buffer.from("%PDF-1.4 fake"))).rejects.toBeInstanceOf(AppError);
  });

  it("rejects crop outside bounds", async () => {
    const buffer = await sharp({
      create: { width: 50, height: 50, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    await expect(
      transformImage(buffer, { crop: { left: 40, top: 40, width: 20, height: 20 } }),
    ).rejects.toMatchObject({ code: "INVALID_CROP" });
  });

  it("creates preview and transforms", async () => {
    const buffer = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .jpeg()
      .toBuffer();

    const preview = await createPreview(buffer);
    expect(preview.contentType).toBe("image/webp");
    expect(preview.data.length).toBeGreaterThan(0);

    const transformed = await transformImage(buffer, {
      resize: { width: 100 },
      format: "png",
    });
    expect(transformed.contentType).toBe("image/png");
    expect(transformed.meta.width).toBe(100);
  });
});

describe("image schemas", () => {
  it("rejects oversized transform dimensions", () => {
    const result = transformSchema().safeParse({
      resize: { width: 50_000 },
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty transform bodies", () => {
    expect(transformSchema().safeParse({}).success).toBe(false);
  });

  it("accepts a valid transform body", () => {
    const result = transformSchema().safeParse({
      resize: { width: 200, fit: "inside" },
      format: "webp",
      quality: 80,
    });
    expect(result.success).toBe(true);
  });

  it("validates image id uuid params", () => {
    expect(imageIdParamSchema.safeParse({ id: "not-a-uuid" }).success).toBe(false);
    expect(
      imageIdParamSchema.safeParse({ id: "00000000-0000-4000-8000-000000000001" }).success,
    ).toBe(true);
  });

  it("defaults list pagination limit", () => {
    const result = listImagesQuerySchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.limit).toBe(20);
  });
});

describe("app http surface", () => {
  it("serves health without dependencies", async () => {
    const app = createApp();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("returns structured 404", async () => {
    const app = createApp();
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("rejects unauthenticated image access", async () => {
    const app = createApp();
    const res = await app.request("/api/v1/images");
    expect(res.status).toBe(401);
  });

  it("rejects image access with invalid bearer token", async () => {
    const app = createApp();
    const res = await app.request("/api/v1/images", {
      headers: { authorization: "Bearer not-a-jwt" },
    });
    expect(res.status).toBe(401);
  });

  it("signs access tokens for authenticated flows", async () => {
    const token = await signAccessToken(
      "00000000-0000-4000-8000-000000000001",
      "user@example.com",
    );
    expect(token.split(".")).toHaveLength(3);
  });
});
