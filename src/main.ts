import { env } from "./env";
import { initDatabase } from "./db/connection";
import { runMigrations } from "./db/migrate";
import { initServerIdentity } from "./crypto/identity";
import { app } from "./app";
import { handleRelayUpgrade, relayWebSocket } from "./relay/ws-handler";
import { sweepNonces } from "./services/nonce.service";
import { sweepInvites } from "./services/invites.service";

await initServerIdentity();
const db = initDatabase();
await runMigrations(db);

// Periodic cleanup of expired nonces / consumed-or-expired invite codes.
const sweepTimer = setInterval(() => {
  sweepNonces();
  sweepInvites();
}, 5 * 60_000);
if (typeof (sweepTimer as { unref?: () => void }).unref === "function") {
  (sweepTimer as { unref: () => void }).unref();
}

const server = Bun.serve({
  port: env.port,
  hostname: env.host,
  idleTimeout: 255,
  maxRequestBodySize: 8 * 1024 * 1024,
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/relay") return handleRelayUpgrade(req, srv);
    return app.fetch(req, { server: srv });
  },
  websocket: relayWebSocket,
});

console.log(
  `[mpid] Identity Server listening on ${server.hostname}:${server.port} (public: ${env.publicUrl})`,
);
if (!process.env.MPID_PUBLIC_URL) {
  console.warn(
    `[mpid] WARNING: MPID_PUBLIC_URL is unset — using the default ${env.publicUrl}. ` +
      "Remote hosts/peers cannot reach a localhost URL, the advertised relay URL will be wrong, " +
      "and host tokens (audience-bound to this URL) will FAIL to verify (401). " +
      "Set MPID_PUBLIC_URL to your externally-reachable https URL (e.g. https://mp-attest.lumiverse.chat).",
  );
} else if (env.publicUrl.startsWith("http://") && !env.publicUrl.includes("localhost") && !env.publicUrl.includes("127.0.0.1")) {
  console.warn(
    "[mpid] WARNING: MPID_PUBLIC_URL is not https. The relay carries bearer tokens + chat frames — run behind a TLS proxy in production.",
  );
}
