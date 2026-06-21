import { Hono } from "hono";
import type { AppEnv } from "../types";
import { reconnectMember } from "../services/reconnect.service";
import { buildPeerGrant } from "../services/grant.service";
import { rateLimit } from "../middleware/rate-limit";

const app = new Hono<AppEnv>();

// A reconnect token is high-entropy + signed, so brute force is hopeless; the
// limiter is just a DoS guard on the verify path.
const reconnectLimiter = rateLimit({
  bucket: "reconnect",
  max: 20,
  windowMs: 5 * 60_000,
  message: "Too many reconnect attempts. Try again shortly.",
});

/**
 * Peer side: exchange a durable reconnect token for a fresh JoinGrant. Re-mints
 * the reconnect token too (sliding expiry) so active members never lose access
 * while abandoned tokens still age out.
 */
app.post("/reconnect", reconnectLimiter, async (c) => {
  const body = await c.req.json().catch(() => ({}) as any);
  const token = typeof body.reconnectToken === "string" ? body.reconnectToken : "";
  if (!token) return c.json({ error: "invalid request" }, 400);

  const res = await reconnectMember(token);
  if (!res.ok) {
    if (res.reason === "banned") return c.json({ error: "banned from this room" }, 403);
    if (res.reason === "closed") return c.json({ error: "room is no longer open" }, 410);
    return c.json({ error: "invalid or expired reconnect token" }, 403);
  }

  const grant = await buildPeerGrant(res.roomId, res.memberId, res.peerPub);
  return c.json(grant);
});

export { app as reconnectRoutes };
