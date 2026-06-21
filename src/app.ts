import { Hono } from "hono";
import { env } from "./env";
import type { AppEnv } from "./types";
import { securityHeaders } from "./middleware/security-headers";
import { healthRoutes } from "./routes/health.routes";
import { roomsRoutes } from "./routes/rooms.routes";
import { invitesRoutes } from "./routes/invites.routes";
import { joinRoutes } from "./routes/join.routes";
import { reconnectRoutes } from "./routes/reconnect.routes";
import { avatarsRoutes } from "./routes/avatars.routes";

const app = new Hono<AppEnv>();

app.use("*", securityHeaders);

// Bearer-token auth + no cookies → CSRF is structurally impossible. CORS is
// only opened for explicitly-configured browser origins (the host's frontend
// making /join calls + fetching avatars).
app.use("*", async (c, next) => {
  const origin = c.req.header("origin");
  if (origin && env.trustedOrigins.includes(origin)) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Vary", "Origin");
    c.header("Access-Control-Allow-Headers", "authorization, content-type");
    c.header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  }
  if (c.req.method === "OPTIONS") return c.body(null, 204);
  return next();
});

app.route("/", healthRoutes);
app.route("/", roomsRoutes);
app.route("/", invitesRoutes);
app.route("/", joinRoutes);
app.route("/", reconnectRoutes);
app.route("/", avatarsRoutes);

app.notFound((c) => c.json({ error: "not found" }, 404));

export { app };
