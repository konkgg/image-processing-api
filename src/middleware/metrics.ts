import { createMiddleware } from "hono/factory";
import client from "prom-client";

client.collectDefaultMetrics({ register: client.register });

export const httpRequestDuration = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "Duration of HTTP requests in seconds",
  labelNames: ["method", "route", "status"] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
});

export const metricsMiddleware = createMiddleware(async (c, next) => {
  const start = process.hrtime.bigint();
  await next();
  const end = process.hrtime.bigint();
  const seconds = Number(end - start) / 1e9;
  const route = c.req.routePath || c.req.path;
  httpRequestDuration.observe(
    {
      method: c.req.method,
      route,
      status: String(c.res.status),
    },
    seconds,
  );
});

export async function metricsHandler(): Promise<string> {
  return client.register.metrics();
}

export function metricsContentType(): string {
  return client.register.contentType;
}
