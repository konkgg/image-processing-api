import sharp from "sharp";
import { loadEnv } from "../config/env.js";
import { AppError } from "../lib/errors.js";

const FORMAT_TO_MIME: Record<string, string> = {
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp", "gif"]);

export interface ImageMeta {
  width: number;
  height: number;
  format: "jpeg" | "png" | "webp" | "gif";
  size: number;
  pages?: number;
}

export interface TransformOptions {
  resize?: { width?: number; height?: number; fit?: "cover" | "contain" | "fill" | "inside" | "outside" };
  crop?: { left: number; top: number; width: number; height: number };
  rotate?: number;
  format?: "jpeg" | "png" | "webp" | "gif";
  quality?: number;
}

let sharpConfigured = false;

function configureSharp(): void {
  if (sharpConfigured) return;
  const env = loadEnv();
  sharp.concurrency(env.SHARP_CONCURRENCY);
  sharpConfigured = true;
}

function sharpOptions() {
  const env = loadEnv();
  return {
    animated: true,
    limitInputPixels: env.MAX_IMAGE_PIXELS,
    failOn: "error" as const,
    sequentialRead: true,
  };
}

function wrapSharpError(err: unknown): never {
  if (err instanceof AppError) throw err;
  const message = err instanceof Error ? err.message : "Invalid image";
  throw new AppError("INVALID_IMAGE", message, 400);
}

export function mimeForFormat(format: string): string {
  const mime = FORMAT_TO_MIME[format];
  if (!mime) {
    throw new AppError("UNSUPPORTED_MEDIA", "Only jpeg, png, webp, and gif are supported", 415, {
      format,
    });
  }
  return mime;
}

export function assertAllowedMime(mime: string): void {
  const allowed = new Set(Object.values(FORMAT_TO_MIME));
  if (!allowed.has(mime)) {
    throw new AppError(
      "UNSUPPORTED_MEDIA",
      "Only jpeg, png, webp, and gif are supported",
      415,
      { mime },
    );
  }
}

export function assertAllowedFormat(format: string): asserts format is ImageMeta["format"] {
  if (!ALLOWED_FORMATS.has(format)) {
    throw new AppError(
      "UNSUPPORTED_MEDIA",
      "Only jpeg, png, webp, and gif are supported",
      415,
      { format },
    );
  }
}

export async function readMeta(buffer: Buffer): Promise<ImageMeta> {
  configureSharp();
  const env = loadEnv();
  try {
    const meta = await sharp(buffer, sharpOptions()).metadata();
    if (!meta.width || !meta.height || !meta.format) {
      throw new AppError("INVALID_IMAGE", "Could not read image dimensions", 400);
    }
    assertAllowedFormat(meta.format);
    if (meta.width > env.MAX_IMAGE_DIMENSION || meta.height > env.MAX_IMAGE_DIMENSION) {
      throw new AppError(
        "IMAGE_TOO_LARGE",
        `Image dimensions exceed ${env.MAX_IMAGE_DIMENSION}px`,
        400,
      );
    }
    const pages = meta.pages ?? 1;
    if (pages > env.MAX_ANIMATED_FRAMES) {
      throw new AppError(
        "IMAGE_TOO_LARGE",
        `Animated images may have at most ${env.MAX_ANIMATED_FRAMES} frames`,
        400,
      );
    }
    const pixels = meta.width * meta.height * pages;
    if (pixels > env.MAX_IMAGE_PIXELS) {
      throw new AppError("IMAGE_TOO_LARGE", "Image exceeds maximum pixel budget", 400);
    }
    return {
      width: meta.width,
      height: meta.height,
      format: meta.format,
      size: buffer.length,
      pages,
    };
  } catch (err) {
    wrapSharpError(err);
  }
}

export async function createPreview(buffer: Buffer): Promise<{ data: Buffer; contentType: string }> {
  configureSharp();
  const env = loadEnv();
  try {
    // First-frame preview for animated sources
    const data = await sharp(buffer, { ...sharpOptions(), pages: 1 })
      .rotate()
      .resize({
        width: env.PREVIEW_MAX_EDGE,
        height: env.PREVIEW_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .toBuffer();
    return { data, contentType: "image/webp" };
  } catch (err) {
    wrapSharpError(err);
  }
}

export async function transformImage(
  buffer: Buffer,
  options: TransformOptions,
): Promise<{ data: Buffer; contentType: string; meta: ImageMeta }> {
  configureSharp();
  const env = loadEnv();
  const source = await readMeta(buffer);

  if (options.crop) {
    const { left, top, width, height } = options.crop;
    if (left + width > source.width || top + height > source.height) {
      throw new AppError("INVALID_CROP", "Crop rectangle is outside image bounds", 400);
    }
  }
  if (options.resize?.width && options.resize.width > env.MAX_IMAGE_DIMENSION) {
    throw new AppError("INVALID_TRANSFORM", "Resize width exceeds maximum dimension", 400);
  }
  if (options.resize?.height && options.resize.height > env.MAX_IMAGE_DIMENSION) {
    throw new AppError("INVALID_TRANSFORM", "Resize height exceeds maximum dimension", 400);
  }

  try {
    // Auto-orient from EXIF once; optional rotate is applied after crop/resize
    let pipeline = sharp(buffer, sharpOptions()).rotate();

    if (options.crop) {
      pipeline = pipeline.extract(options.crop);
    }
    if (options.resize) {
      pipeline = pipeline.resize({
        width: options.resize.width,
        height: options.resize.height,
        fit: options.resize.fit ?? "inside",
        withoutEnlargement: true,
      });
    }
    if (options.rotate) {
      pipeline = pipeline.rotate(options.rotate);
    }

    const format = options.format ?? "jpeg";
    const quality = options.quality ?? 85;
    switch (format) {
      case "png":
        pipeline = pipeline.png();
        break;
      case "webp":
        pipeline = pipeline.webp({ quality });
        break;
      case "gif":
        pipeline = pipeline.gif();
        break;
      default:
        pipeline = pipeline.jpeg({ quality });
    }

    const data = await pipeline.toBuffer();
    const meta = await readMeta(data);
    return { data, contentType: mimeForFormat(format), meta };
  } catch (err) {
    wrapSharpError(err);
  }
}

export function extensionForMime(mime: string): string {
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    default:
      return "bin";
  }
}

export function extensionForFormat(format: ImageMeta["format"]): string {
  return extensionForMime(mimeForFormat(format));
}
