/** Config loader. All values come from the environment with safe defaults. */

import { resolve } from "node:path";

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const publicUrl = (process.env.MPID_PUBLIC_URL || "http://localhost:8787").replace(/\/+$/, "");

export const env = {
  port: intEnv("MPID_PORT", 8787),
  host: process.env.MPID_HOST || "::",
  /** Public URL, no trailing slash. Used as token audience + advertised base. */
  publicUrl,
  dataDir: resolve(process.env.MPID_DATA_DIR || "./data"),

  roomCapacity: Math.min(intEnv("MPID_ROOM_CAPACITY", 8), 8),
  maxRooms: intEnv("MPID_MAX_ROOMS", 1000),
  maxConnPerIp: intEnv("MPID_MAX_CONN_PER_IP", 20),
  // Max relay frame size. Bounds per-frame memory/bandwidth (× connections ×
  // IPs) — a shared-server abuse ceiling, NOT a client capability. 512 KB
  // comfortably fits room hydration (avatars + message tail). Advertised to
  // hosts so their hydration budget tracks it. Clamped to [64 KB, 4 MB].
  maxFrameBytes: Math.max(64 * 1024, Math.min(4 * 1024 * 1024, intEnv("MPID_MAX_FRAME_BYTES", 512 * 1024))),

  inviteTtlSeconds: intEnv("MPID_INVITE_TTL_SECONDS", 900),
  peerTokenTtlSeconds: intEnv("MPID_PEER_TOKEN_TTL_SECONDS", 3600),
  hostTokenTtlSeconds: intEnv("MPID_HOST_TOKEN_TTL_SECONDS", 300),
  directTokenTtlSeconds: intEnv("MPID_DIRECT_TOKEN_TTL_SECONDS", 120),
  // Durable reconnect-token lifetime (default 30 days). Long-lived but
  // REVOCABLE: every reconnect re-checks live membership + ban state, so a
  // kicked/banned member can't reconnect even with an unexpired token.
  reconnectTokenTtlSeconds: intEnv("MPID_RECONNECT_TOKEN_TTL_SECONDS", 30 * 24 * 60 * 60),

  trustedOrigins: (process.env.MPID_TRUSTED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),

  /** Derived: the wss/ws relay endpoint advertised to peers. */
  get relayUrl(): string {
    return this.publicUrl.replace(/^http/, "ws") + "/relay";
  },
};

export type Env = typeof env;
