import { Hono } from "hono";
import type { AppEnv } from "../types";
import { createInvite, revokeInvite } from "../services/invites.service";
import { requireToken } from "../middleware/require-auth";
import { rateLimit } from "../middleware/rate-limit";

const app = new Hono<AppEnv>();

const inviteLimiter = rateLimit({ bucket: "invite", max: 30, windowMs: 60_000 });

/** Mint a fresh one-time invite code for the room (host-authed). */
app.post("/rooms/:roomId/invites", requireToken("host"), inviteLimiter, async (c) => {
  const roomId = c.get("roomId");
  if (c.req.param("roomId") !== roomId) return c.json({ error: "forbidden" }, 403);
  const res = await createInvite(roomId);
  if ("error" in res) return c.json({ error: res.error }, 429);
  return c.json(res);
});

app.delete("/rooms/:roomId/invites/:inviteId", requireToken("host"), (c) => {
  const roomId = c.get("roomId");
  if (c.req.param("roomId") !== roomId) return c.json({ error: "forbidden" }, 403);
  const ok = revokeInvite(roomId, c.req.param("inviteId"));
  return c.json({ ok });
});

export { app as invitesRoutes };
