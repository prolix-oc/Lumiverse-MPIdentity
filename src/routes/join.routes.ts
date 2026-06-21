import { Hono } from "hono";
import type { AppEnv } from "../types";
import { redeemInvite } from "../services/invites.service";
import { buildPeerGrant } from "../services/grant.service";
import * as hub from "../relay/hub";
import { getServerSecret } from "../crypto/identity";
import { sha256Hex, bytesToHex } from "../crypto/hex";
import { rateLimit } from "../middleware/rate-limit";
import { getClientIp } from "../middleware/client-ip";

const app = new Hono<AppEnv>();

// Strict rate-limit + the 128-bit code space make online brute force hopeless.
const joinLimiter = rateLimit({
  bucket: "join",
  max: 10,
  windowMs: 5 * 60_000,
  message: "Too many join attempts. Try again shortly.",
});

app.post("/join", joinLimiter, async (c) => {
  const body = await c.req.json().catch(() => ({}) as any);
  const code = String(body.code || "");
  const peerPub = String(body.peerPub || "");
  const displayName = String(body.displayName || "").slice(0, 64);

  if (!code || !/^[0-9a-f]{16,128}$/i.test(peerPub)) {
    return c.json({ error: "invalid request" }, 400);
  }

  // Hash the IP with the server secret as salt so we never store raw IPs.
  const ipHash = await sha256Hex(bytesToHex(getServerSecret()) + getClientIp(c));

  const redeem = await redeemInvite(code, peerPub.toLowerCase(), displayName, ipHash);
  if (!redeem.ok) {
    // 'invalid' merges wrong/used/expired/revoked → no oracle. banned/full are
    // post-valid-code states, safe to distinguish.
    if (redeem.reason === "banned") return c.json({ error: "banned from this room" }, 403);
    if (redeem.reason === "full") return c.json({ error: "room is full" }, 409);
    return c.json({ error: "invalid or expired invite" }, 403);
  }

  // The one-time code is now spent — signal the host (over the relay) so it
  // rolls a fresh code to share with the next guest. Best-effort: a host that
  // isn't relay-connected just won't auto-cycle (it can mint manually).
  hub.notifyHost(redeem.roomId, { v: 1, t: "ctrl", d: { type: "invite_consumed", memberId: redeem.memberId } });

  // Mint the access (peer) token, the durable reconnect token, and transport.
  const grant = await buildPeerGrant(redeem.roomId, redeem.memberId, peerPub.toLowerCase());
  return c.json(grant);
});

export { app as joinRoutes };
