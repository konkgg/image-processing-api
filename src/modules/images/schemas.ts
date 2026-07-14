import { z } from "zod";
import { loadEnv } from "../../config/env.js";

export function transformSchema() {
  const env = loadEnv();
  const maxDim = env.MAX_IMAGE_DIMENSION;
  return z
    .object({
      resize: z
        .object({
          width: z.number().int().positive().max(maxDim).optional(),
          height: z.number().int().positive().max(maxDim).optional(),
          fit: z.enum(["cover", "contain", "fill", "inside", "outside"]).optional(),
        })
        .optional(),
      crop: z
        .object({
          left: z.number().int().nonnegative(),
          top: z.number().int().nonnegative(),
          width: z.number().int().positive().max(maxDim),
          height: z.number().int().positive().max(maxDim),
        })
        .optional(),
      rotate: z.number().optional(),
      format: z.enum(["jpeg", "png", "webp", "gif"]).optional(),
      quality: z.number().int().min(1).max(100).optional(),
      overwrite: z.boolean().optional().default(false),
    })
    .refine(
      (body) =>
        Boolean(body.resize || body.crop || body.rotate !== undefined || body.format),
      { message: "At least one transform operation is required" },
    );
}

export type TransformBody = z.infer<ReturnType<typeof transformSchema>>;

export const imageIdParamSchema = z.object({
  id: z.string().uuid(),
});

export const listImagesQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).default(20),
  cursor: z.string().uuid().optional(),
});
