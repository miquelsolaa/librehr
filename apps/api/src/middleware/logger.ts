import pino, { type DestinationStream, type Logger } from "pino";
import type { MiddlewareHandler } from "hono";
import { logPath } from "../lib/log-path.js";

// Defense in depth: nothing should log these fields, but if a future call
// passes headers or a body through, the credentials are censored.
const REDACT_PATHS = [
  "authorization",
  "cookie",
  "token",
  "password",
  "*.authorization",
  "*.cookie",
  "*.token",
  "*.password",
];

export function createLogger(destination?: DestinationStream): Logger {
  const options = {
    level: process.env["LOG_LEVEL"] || "info",
    formatters: {
      level: (label: string) => ({ level: label }),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: "[redacted]" },
  };
  return destination ? pino(options, destination) : pino(options);
}

export const logger = createLogger();

export const loggerMiddleware: MiddlewareHandler = async (c, next) => {
  const start = Date.now();
  const requestId = c.get("requestId") as string | undefined;

  await next();

  const duration = Date.now() - start;
  // Strictly log structured metadata without personal identifiable
  // information. The route template, not the raw path: path parameters can be
  // tokens or ids.
  logger.info({
    requestId,
    method: c.req.method,
    path: logPath(c),
    status: c.res.status,
    durationMs: duration,
  });
};
