import { Hono } from "hono";
import { env } from "../env";
import type { AppEnv } from "../types";
import { registerRoom, heartbeatRoom, closeRoom } from "../services/rooms.service";
import { requireToken } from "../middleware/require-auth";
import { rateLimit } from "../middleware/rate-limit";

const app = new Hono<AppEnv>();

const registerLimiter = rateLimit({ bucket: "register", max: 20, windowMs: 60_000 });

/**
 * Register (or idempotently re-register) a room. This is the FIRST host call,
 * so it can't carry a host token yet — the host supplies its self-generated
 * roomId + per-room secret over TLS. Subsequent control requires a host token
 * proving knowledge of that secret. Capped + rate-limited against abuse.
 */
app.post("/rooms", registerLimiter, async (c) => {
  const body = await c.req.json().catch(() => ({}) as any);
  const res = registerRoom({
    roomId: String(body.roomId || ""),
    roomSecret: String(body.roomSecret || ""),
    displayName: typeof body.displayName === "string" ? body.displayName : undefined,
    reachability: typeof body.reachability === "string" ? body.reachability : undefined,
    advertisedUrl: typeof body.advertisedUrl === "string" ? body.advertisedUrl : null,
    maxPeers: typeof body.maxPeers === "number" ? body.maxPeers : undefined,
  });
  if (!res.ok) return c.json({ error: res.reason }, res.reason === "capacity" ? 503 : 409);
  // Advertise the relay frame cap so the host can size its hydration to fit.
  return c.json({ ok: true, relayUrl: env.relayUrl, maxFrameBytes: env.maxFrameBytes }, 201);
});

app.post("/rooms/:roomId/heartbeat", requireToken("host"), async (c) => {
  const roomId = c.get("roomId");
  if (c.req.param("roomId") !== roomId) return c.json({ error: "forbidden" }, 403);
  const body = await c.req.json().catch(() => ({}) as any);
  const ok = heartbeatRoom(
    roomId,
    typeof body.reachability === "string" ? body.reachability : undefined,
    typeof body.advertisedUrl === "string" ? body.advertisedUrl : undefined,
    typeof body.maxPeers === "number" ? body.maxPeers : undefined,
  );
  return c.json({ ok });
});

app.post("/rooms/:roomId/close", requireToken("host"), (c) => {
  const roomId = c.get("roomId");
  if (c.req.param("roomId") !== roomId) return c.json({ error: "forbidden" }, 403);
  closeRoom(roomId);
  return c.json({ ok: true });
});

export { app as roomsRoutes };
