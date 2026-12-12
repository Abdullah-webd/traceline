import pino from "pino";

/** Structured logs. Never pass tokens, ticket text or customer content here. */
export const log = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  redact: ["token", "*.token", "authorization", "*.authorization"],
  base: undefined,
});
