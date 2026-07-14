import { createMiddleware } from "hono/factory";
import { logger } from "../lib/logger.js";
import type { RequestIdVariables } from "./request-id.js";

export const loggingMiddleware = createMiddleware<{ Variables: RequestIdVariables }>(
  async (c, next) => {
    const start = Date.now();
    await next();
    logger.info({
      requestId: c.get("requestId"),
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      latencyMs: Date.now() - start,
    });
  },
);
