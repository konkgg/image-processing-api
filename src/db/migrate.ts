import "dotenv/config";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb, closeDb } from "./client.js";
import { logger } from "../lib/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function runMigrations(): Promise<void> {
  const db = getDb();
  // In production image, migrations are copied next to compiled JS
  const candidates = [
    path.join(__dirname, "migrations"),
    path.join(__dirname, "../../src/db/migrations"),
  ];
  const { existsSync } = await import("node:fs");
  const migrationsFolder = candidates.find((p) => existsSync(p));
  if (!migrationsFolder) {
    throw new Error(`Migrations folder not found. Tried: ${candidates.join(", ")}`);
  }
  await migrate(db, { migrationsFolder });
  logger.info({ migrationsFolder }, "Database migrations applied");
}

const isCli =
  process.argv[1] &&
  (process.argv[1].endsWith("migrate.ts") || process.argv[1].endsWith("migrate.js"));

if (isCli) {
  runMigrations()
    .then(() => closeDb())
    .then(() => process.exit(0))
    .catch((err) => {
      logger.error({ err }, "Migration failed");
      process.exit(1);
    });
}
