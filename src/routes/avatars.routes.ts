import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../types";
import { storeAvatar, getAvatarMeta, avatarPath } from "../services/avatars.service";
import { requireToken } from "../middleware/require-auth";

const app = new Hono<AppEnv>();

const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB

/** Peer uploads a raw image; the server re-encodes it to WebP (sharp). */
app.post(
  "/rooms/:roomId/avatars",
  requireToken("peer"),
  bodyLimit({ maxSize: MAX_AVATAR_BYTES, onError: (c) => c.json({ error: "too large" }, 413) }),
  async (c) => {
    const roomId = c.get("roomId");
    if (c.req.param("roomId") !== roomId) return c.json({ error: "forbidden" }, 403);
    const claims = c.get("claims");

    const buf = new Uint8Array(await c.req.arrayBuffer());
    if (buf.length === 0) return c.json({ error: "empty body" }, 400);

    const res = await storeAvatar(roomId, claims.mid || "", buf);
    if (!res.ok) return c.json({ error: res.reason }, 415);
    return c.json({ url: `/avatars/${res.hash}`, hash: res.hash });
  },
);

/** Serve a re-encoded avatar by content hash. Content-type is server-owned. */
app.get("/avatars/:hash", async (c) => {
  const hash = c.req.param("hash");
  const meta = getAvatarMeta(hash);
  if (!meta) return c.json({ error: "not found" }, 404);

  const file = Bun.file(avatarPath(hash));
  if (!(await file.exists())) return c.json({ error: "not found" }, 404);

  c.header("Content-Type", "image/webp");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Cache-Control", "public, max-age=31536000, immutable");
  // Avatars are embedded by the host's (cross-origin) frontend, so allow
  // cross-origin embedding while keeping nosniff + a sandboxed CSP.
  c.header("Cross-Origin-Resource-Policy", "cross-origin");
  c.header("Content-Security-Policy", "default-src 'none'; sandbox");
  return c.body(await file.arrayBuffer());
});

export { app as avatarsRoutes };
