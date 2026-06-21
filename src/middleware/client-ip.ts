import type { Context } from "hono";

/**
 * Best-effort client IP. Behind a TLS-terminating proxy the real client is in
 * x-forwarded-for / x-real-ip; we trust those because this server is designed
 * to run behind such a proxy. Falls back to the socket address.
 */
export function getClientIp(c: Context): string {
  const xff = c.req.header("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = c.req.header("x-real-ip");
  if (real) return real.trim();
  // Bun exposes the socket address via server.requestIP(req); the Hono Bun
  // adapter passes the Bun server as c.env.
  try {
    const server = (c.env as any)?.server ?? (c.env as any);
    const info = server?.requestIP?.(c.req.raw);
    if (info?.address) return info.address as string;
  } catch {
    // ignore
  }
  return "unknown";
}
