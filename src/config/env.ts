import { z } from "zod";

const durationRegex = /^\d+[smhd]$/;

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_PUBLIC_URL: z.string().url(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_MFA_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().regex(durationRegex).default("15m"),
  JWT_REFRESH_TTL: z.string().regex(durationRegex).default("7d"),
  JWT_MFA_TTL: z.string().regex(durationRegex).default("5m"),
  TOTP_ENCRYPTION_KEY: z.string().length(64),
  TOTP_ISSUER: z.string().min(1).default("ImageProcessingAPI"),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),

  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().min(1).default("us-east-1"),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET: z.string().min(1).default("images"),
  S3_FORCE_PATH_STYLE: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),

  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_USER: z.string().optional().default(""),
  SMTP_PASS: z.string().optional().default(""),
  SMTP_FROM: z.string().email(),
  SMTP_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),

  CORS_ORIGINS: z.string().default("http://localhost"),

  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(10_485_760),
  PREVIEW_MAX_EDGE: z.coerce.number().int().positive().default(256),
  MAX_IMAGE_PIXELS: z.coerce.number().int().positive().default(16_777_216),
  MAX_IMAGE_DIMENSION: z.coerce.number().int().positive().default(8192),
  MAX_ANIMATED_FRAMES: z.coerce.number().int().positive().default(100),
  SHARP_CONCURRENCY: z.coerce.number().int().positive().default(1),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(100),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_IMAGE_MAX: z.coerce.number().int().positive().default(30),

  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | null = null;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (cached) return cached;
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.flatten().fieldErrors;
    throw new Error(`Invalid environment: ${JSON.stringify(details)}`);
  }
  cached = parsed.data;
  return cached;
}

export function resetEnvCache(): void {
  cached = null;
}

export function corsOrigins(env: Env = loadEnv()): string[] {
  return env.CORS_ORIGINS.split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}
