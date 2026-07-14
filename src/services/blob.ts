import {
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { loadEnv } from "../config/env.js";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";

let client: S3Client | null = null;
let bucketName: string | null = null;

function getClient(): S3Client {
  if (!client) {
    const env = loadEnv();
    client = new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY,
        secretAccessKey: env.S3_SECRET_KEY,
      },
    });
    bucketName = env.S3_BUCKET;
  }
  return client;
}

function getBucket(): string {
  if (!bucketName) {
    bucketName = loadEnv().S3_BUCKET;
  }
  return bucketName;
}

export async function ensureBucket(): Promise<void> {
  const s3 = getClient();
  const bucket = getBucket();
  const maxAttempts = 20;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      try {
        await s3.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch {
        await s3.send(new CreateBucketCommand({ Bucket: bucket }));
        logger.info({ bucket }, "Created object-storage bucket");
      }
      return;
    } catch (err) {
      lastError = err;
      logger.warn({ err, attempt, bucket }, "Waiting for object storage");
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Object storage unavailable");
}

export async function uploadObject(
  key: string,
  data: Buffer,
  contentType: string,
): Promise<void> {
  await getClient().send(
    new PutObjectCommand({
      Bucket: getBucket(),
      Key: key,
      Body: data,
      ContentType: contentType,
      ContentLength: data.length,
    }),
  );
}

export async function downloadObject(
  key: string,
): Promise<{ data: Buffer; contentType: string }> {
  try {
    const result = await getClient().send(
      new GetObjectCommand({
        Bucket: getBucket(),
        Key: key,
      }),
    );
    if (!result.Body) {
      throw new AppError("BLOB_NOT_FOUND", "Image object not found", 404);
    }
    const bytes = await result.Body.transformToByteArray();
    return {
      data: Buffer.from(bytes),
      contentType: result.ContentType ?? "application/octet-stream",
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("BLOB_NOT_FOUND", "Image object not found", 404);
  }
}

export async function deleteObject(key: string): Promise<void> {
  await getClient().send(
    new DeleteObjectCommand({
      Bucket: getBucket(),
      Key: key,
    }),
  );
}

/** Best-effort cleanup for compensating transactions. */
export async function deleteObjectQuietly(key: string): Promise<void> {
  try {
    await deleteObject(key);
  } catch (err) {
    logger.warn({ err, key }, "Failed to clean up object");
  }
}

export async function pingStorage(): Promise<void> {
  await getClient().send(new HeadBucketCommand({ Bucket: getBucket() }));
}
