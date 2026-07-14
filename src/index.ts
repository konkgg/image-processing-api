import "dotenv/config";
import { serve } from "@hono/node-server";
import { loadEnv } from "./config/env.js";
import { createApp } from "./app.js";
import { connectRedis, closeRedis } from "./redis/client.js";
import { closeDb } from "./db/client.js";
import { ensureBucket } from "./services/blob.js";
import { logger } from "./lib/logger.js";

async function main() {
  const env = loadEnv();
  await connectRedis();
  await ensureBucket();

  const app = createApp();
  const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
    logger.info({ port: info.port }, "Image Processing API listening");
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down");

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 10_000).unref();
    });

    await Promise.allSettled([closeRedis(), closeDb()]);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.error({ err }, "Fatal startup error");
  process.exit(1);
});
