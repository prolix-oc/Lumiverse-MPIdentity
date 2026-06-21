import { Hono } from "hono";

const app = new Hono();

app.get("/healthz", (c) => c.json({ ok: true, service: "mpidentity" }));

export { app as healthRoutes };
