/** Token-bucket rate limiter (in-process, per IP+bucket). */

import type { Context, MiddlewareHandler } from "hono";
import { getClientIp } from "./client-ip";

export interface RateLimitOptions {
  max: number;
  windowMs: number;
  bucket?: string;
  message?: string;
  key?: (c: Context) => string;
}

interface BucketEntry {
  tokens: number;
  updatedAt: number;
}

const buckets = new Map<string, BucketEntry>();
const MAX_BUCKETS = 10_000;
let sweepTimer: ReturnType<typeof setInterval> | null = null;

function startSweep(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets) {
      if (now - entry.updatedAt > 10 * 60 * 1000) buckets.delete(key);
    }
  }, 60_000);
  if (typeof (sweepTimer as { unref?: () => void }).unref === "function") {
    (sweepTimer as { unref: () => void }).unref();
  }
}

function consume(key: string, max: number, windowMs: number, now: number): { allowed: boolean; retryAfterMs: number } {
  while (buckets.size >= MAX_BUCKETS && !buckets.has(key)) {
    const oldest = buckets.keys().next();
    if (oldest.done) break;
    buckets.delete(oldest.value);
  }
  const rate = max / windowMs;
  let entry = buckets.get(key);
  if (!entry) {
    buckets.set(key, { tokens: max - 1, updatedAt: now });
    return { allowed: true, retryAfterMs: 0 };
  }
  entry.tokens = Math.min(max, entry.tokens + (now - entry.updatedAt) * rate);
  entry.updatedAt = now;
  if (entry.tokens >= 1) {
    entry.tokens -= 1;
    return { allowed: true, retryAfterMs: 0 };
  }
  return { allowed: false, retryAfterMs: Math.ceil((1 - entry.tokens) / rate) };
}

export function rateLimit(options: RateLimitOptions): MiddlewareHandler {
  startSweep();
  const bucket = options.bucket ?? "default";
  const message = options.message ?? "Too many requests, slow down.";
  return async (c, next) => {
    const key = options.key ? options.key(c) : `${bucket}:${getClientIp(c)}`;
    const decision = consume(key, options.max, options.windowMs, Date.now());
    if (decision.allowed) return next();
    const retrySec = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
    c.header("Retry-After", String(retrySec));
    return c.json({ error: message, retryAfterSeconds: retrySec }, 429);
  };
}
