import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requestIdMiddleware, type RequestIdVariables } from "./middleware/request-id.js";
import { loggingMiddleware } from "./middleware/logging.js";
import { rateLimitMiddleware } from "./middleware/rate-limit.js";
import { metricsMiddleware, metricsHandler, metricsContentType } from "./middleware/metrics.js";
import { authRoutes } from "./modules/auth/routes.js";
import { userRoutes } from "./modules/users/routes.js";
import { imageRoutes } from "./modules/images/routes.js";
import { getPool } from "./db/client.js";
import { getRedis } from "./redis/client.js";
import { pingStorage } from "./services/blob.js";
import { AppError, isAppError, toErrorBody } from "./lib/errors.js";
import { logger } from "./lib/logger.js";
import { corsOrigins, loadEnv } from "./config/env.js";
import type { AuthVariables } from "./middleware/auth.js";

export type AppVariables = RequestIdVariables & Partial<AuthVariables>;

export function createApp() {
  const app = new Hono<{ Variables: AppVariables }>();
  const env = loadEnv();
  const origins = corsOrigins(env);

  app.use(
    "*",
    cors({
      origin: origins,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
      exposeHeaders: ["X-Request-Id", "Retry-After"],
      maxAge: 86400,
    }),
  );
  app.use("*", requestIdMiddleware);
  app.use("*", loggingMiddleware);
  app.use("*", metricsMiddleware);
  app.use("/api/*", rateLimitMiddleware);

  app.get("/health", (c) => c.json({ status: "ok" }));

  app.get("/ready", async (c) => {
    try {
      await getPool().query("SELECT 1");
      const pong = await getRedis().ping();
      if (pong !== "PONG") throw new Error("redis not ready");
      await pingStorage();
      return c.json({ status: "ready" });
    } catch (err) {
      logger.error({ err }, "Readiness check failed");
      return c.json(toErrorBody(new AppError("NOT_READY", "Dependencies unavailable", 503)), 503);
    }
  });

  // Scraped on the Docker network by Prometheus; Traefik blocks public /metrics
  app.get("/metrics", async (c) => {
    const body = await metricsHandler();
    return c.text(body, 200, { "Content-Type": metricsContentType() });
  });

  app.route("/api/v1/auth", authRoutes);
  app.route("/api/v1/users", userRoutes);
  app.route("/api/v1/images", imageRoutes);

  app.notFound((c) =>
    c.json(toErrorBody(new AppError("NOT_FOUND", "Route not found", 404)), 404),
  );

  app.onError((err, c) => {
    if (isAppError(err)) {
      return c.json(toErrorBody(err), err.status as 400);
    }
    if (err instanceof HTTPException) {
      return c.json(
        toErrorBody(new AppError("HTTP_ERROR", err.message, err.status)),
        err.status,
      );
    }
    logger.error({ err, requestId: c.get("requestId") }, "Unhandled error");
    return c.json(
      toErrorBody(new AppError("INTERNAL", "Internal server error", 500)),
      500,
    );
  });

  return app;
}
