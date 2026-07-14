import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, eq, desc, lt } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import { getDb } from "../../db/client.js";
import { images } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { loadEnv } from "../../config/env.js";
import { requireAuth, requireVerifiedEmail, type AuthVariables } from "../../middleware/auth.js";
import { userImageRateLimit } from "../../middleware/rate-limit.js";
import {
  uploadObject,
  downloadObject,
  deleteObjectQuietly,
} from "../../services/blob.js";
import {
  readMeta,
  createPreview,
  transformImage,
  extensionForFormat,
  mimeForFormat,
} from "../../services/imaging.js";
import {
  transformSchema,
  imageIdParamSchema,
  listImagesQuerySchema,
} from "./schemas.js";

function serializeImage(row: typeof images.$inferSelect) {
  return {
    id: row.id,
    originalName: row.originalName,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    createdAt: row.createdAt,
  };
}

function sanitizeFilename(name: string): string {
  const base = name.replace(/[\r\n"]/g, "").replace(/[^\w.\-()+ ]+/g, "_").trim();
  return (base || "download").slice(0, 200);
}

async function getOwnedImage(userId: string, imageId: string) {
  const db = getDb();
  const row = await db.query.images.findFirst({
    where: and(eq(images.id, imageId), eq(images.userId, userId)),
  });
  if (!row) throw new AppError("NOT_FOUND", "Image not found", 404);
  return row;
}

export const imageRoutes = new Hono<{ Variables: AuthVariables }>();

imageRoutes.use("*", requireAuth, requireVerifiedEmail);
imageRoutes.use("*", userImageRateLimit);

imageRoutes.post("/", async (c) => {
  const env = loadEnv();
  const claims = c.get("user");

  const contentLength = c.req.header("content-length");
  if (contentLength && Number(contentLength) > env.MAX_UPLOAD_BYTES + 1024 * 64) {
    throw new AppError("FILE_TOO_LARGE", `Max upload size is ${env.MAX_UPLOAD_BYTES} bytes`, 413);
  }

  const body = await c.req.parseBody({ all: true });
  const raw = body["file"];
  const file = Array.isArray(raw) ? raw[0] : raw;
  if (!file || typeof file === "string") {
    throw new AppError("MISSING_FILE", "Multipart field 'file' is required", 400);
  }
  if (file.size > env.MAX_UPLOAD_BYTES) {
    throw new AppError("FILE_TOO_LARGE", `Max upload size is ${env.MAX_UPLOAD_BYTES} bytes`, 413);
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const meta = await readMeta(buffer);
  const contentType = mimeForFormat(meta.format);
  const preview = await createPreview(buffer);

  const imageId = uuidv4();
  const ext = extensionForFormat(meta.format);
  const blobKey = `${claims.sub}/${imageId}/original.${ext}`;
  const previewBlobKey = `${claims.sub}/${imageId}/preview.webp`;

  await uploadObject(blobKey, buffer, contentType);
  try {
    await uploadObject(previewBlobKey, preview.data, preview.contentType);
  } catch (err) {
    await deleteObjectQuietly(blobKey);
    throw err;
  }

  try {
    const db = getDb();
    const [row] = await db
      .insert(images)
      .values({
        id: imageId,
        userId: claims.sub,
        blobKey,
        originalName: sanitizeFilename(file.name || `upload.${ext}`),
        contentType,
        sizeBytes: buffer.length,
        width: meta.width,
        height: meta.height,
        previewBlobKey,
      })
      .returning();

    return c.json(serializeImage(row!), 201);
  } catch (err) {
    await deleteObjectQuietly(blobKey);
    await deleteObjectQuietly(previewBlobKey);
    throw err;
  }
});

imageRoutes.get("/", zValidator("query", listImagesQuerySchema), async (c) => {
  const claims = c.get("user");
  const { limit, cursor } = c.req.valid("query");
  const db = getDb();

  let cursorCreatedAt: Date | undefined;
  if (cursor) {
    const cursorRow = await db.query.images.findFirst({
      where: and(eq(images.id, cursor), eq(images.userId, claims.sub)),
    });
    if (!cursorRow) {
      throw new AppError("INVALID_CURSOR", "Cursor image not found", 400);
    }
    cursorCreatedAt = cursorRow.createdAt;
  }

  const rows = await db.query.images.findMany({
    where: cursorCreatedAt
      ? and(eq(images.userId, claims.sub), lt(images.createdAt, cursorCreatedAt))
      : eq(images.userId, claims.sub),
    orderBy: [desc(images.createdAt)],
    limit: limit + 1,
  });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? page[page.length - 1]?.id : undefined;

  return c.json({
    images: page.map(serializeImage),
    nextCursor: nextCursor ?? null,
  });
});

imageRoutes.get("/:id", zValidator("param", imageIdParamSchema), async (c) => {
  const claims = c.get("user");
  const { id } = c.req.valid("param");
  const row = await getOwnedImage(claims.sub, id);
  return c.json(serializeImage(row));
});

imageRoutes.get("/:id/download", zValidator("param", imageIdParamSchema), async (c) => {
  const claims = c.get("user");
  const { id } = c.req.valid("param");
  const row = await getOwnedImage(claims.sub, id);
  const blob = await downloadObject(row.blobKey);
  const filename = sanitizeFilename(row.originalName);
  return new Response(new Uint8Array(blob.data), {
    headers: {
      "Content-Type": blob.contentType,
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
});

imageRoutes.get("/:id/preview", zValidator("param", imageIdParamSchema), async (c) => {
  const claims = c.get("user");
  const { id } = c.req.valid("param");
  const row = await getOwnedImage(claims.sub, id);
  const blob = await downloadObject(row.previewBlobKey);
  return new Response(new Uint8Array(blob.data), {
    headers: { "Content-Type": blob.contentType },
  });
});

imageRoutes.post("/:id/transform", zValidator("param", imageIdParamSchema), async (c) => {
  const claims = c.get("user");
  const { id } = c.req.valid("param");
  const parsed = transformSchema().safeParse(await c.req.json());
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid transform options", 400, parsed.error.flatten());
  }
  const options = parsed.data;
  const row = await getOwnedImage(claims.sub, id);

  const original = await downloadObject(row.blobKey);
  const result = await transformImage(original.data, options);
  const preview = await createPreview(result.data);

  if (options.overwrite) {
    await uploadObject(row.blobKey, result.data, result.contentType);
    await uploadObject(row.previewBlobKey, preview.data, preview.contentType);
    const db = getDb();
    const [updated] = await db
      .update(images)
      .set({
        contentType: result.contentType,
        sizeBytes: result.data.length,
        width: result.meta.width,
        height: result.meta.height,
      })
      .where(eq(images.id, row.id))
      .returning();
    return c.json(serializeImage(updated!));
  }

  const newId = uuidv4();
  const ext = extensionForFormat(result.meta.format);
  const blobKey = `${claims.sub}/${newId}/original.${ext}`;
  const previewBlobKey = `${claims.sub}/${newId}/preview.webp`;
  await uploadObject(blobKey, result.data, result.contentType);
  try {
    await uploadObject(previewBlobKey, preview.data, preview.contentType);
  } catch (err) {
    await deleteObjectQuietly(blobKey);
    throw err;
  }

  try {
    const db = getDb();
    const [created] = await db
      .insert(images)
      .values({
        id: newId,
        userId: claims.sub,
        blobKey,
        originalName: sanitizeFilename(`transformed-${row.originalName}`),
        contentType: result.contentType,
        sizeBytes: result.data.length,
        width: result.meta.width,
        height: result.meta.height,
        previewBlobKey,
      })
      .returning();
    return c.json(serializeImage(created!), 201);
  } catch (err) {
    await deleteObjectQuietly(blobKey);
    await deleteObjectQuietly(previewBlobKey);
    throw err;
  }
});

imageRoutes.delete("/:id", zValidator("param", imageIdParamSchema), async (c) => {
  const claims = c.get("user");
  const { id } = c.req.valid("param");
  const row = await getOwnedImage(claims.sub, id);
  const db = getDb();

  await db.delete(images).where(eq(images.id, row.id));
  await deleteObjectQuietly(row.blobKey);
  await deleteObjectQuietly(row.previewBlobKey);
  return c.json({ message: "Deleted" });
});
