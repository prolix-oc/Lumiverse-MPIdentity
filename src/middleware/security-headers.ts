import type { MiddlewareHandler } from "hono";

/**
 * Global hardening headers. Applied to every response, but set-if-absent so a
 * route (e.g. avatar serving) can opt into cross-origin embedding without being
 * clobbered after next().
 */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  const set = (k: string, v: string) => {
    if (!c.res.headers.has(k)) c.res.headers.set(k, v);
  };
  set("X-Frame-Options", "DENY");
  set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  set("X-Content-Type-Options", "nosniff");
  set("Referrer-Policy", "no-referrer");
  set("Cross-Origin-Resource-Policy", "same-origin");
};
