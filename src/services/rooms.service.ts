import { getDb } from "../db/connection";
import { env } from "../env";
import { hexToBytes } from "../crypto/hex";

export interface RoomRow {
  id: string;
  room_secret: string;
  display_name: string;
  reachability: string;
  advertised_url: string | null;
  status: string;
  last_heartbeat: number;
  max_peers: number;
}

const HEX64 = /^[0-9a-f]{64}$/;

/** Clamp a host-supplied peer cap into [1, server room capacity]. */
function clampMaxPeers(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : env.roomCapacity;
  return Math.max(1, Math.min(env.roomCapacity, n));
}

export function getRoom(roomId: string): RoomRow | null {
  return (getDb().query("SELECT * FROM rooms WHERE id = ?").get(roomId) as RoomRow) ?? null;
}

/** The per-room signing key (for host/direct token verification). */
export function getRoomSecret(roomId: string): Uint8Array | null {
  const room = getRoom(roomId);
  if (!room) return null;
  try {
    return hexToBytes(room.room_secret);
  } catch {
    return null;
  }
}

export type RegisterResult =
  | { ok: true }
  | { ok: false; reason: "capacity" | "exists" | "invalid" };

export function registerRoom(input: {
  roomId: string;
  roomSecret: string; // hex (64 chars = 32 bytes)
  displayName?: string;
  reachability?: string;
  advertisedUrl?: string | null;
  maxPeers?: number;
}): RegisterResult {
  if (!/^[0-9a-f-]{8,64}$/i.test(input.roomId)) return { ok: false, reason: "invalid" };
  if (!HEX64.test(input.roomSecret)) return { ok: false, reason: "invalid" };

  const now = Math.floor(Date.now() / 1000);
  const reachability = input.reachability === "direct" ? "direct" : "relay-only";
  const advertised = sanitizeAdvertisedUrl(input.advertisedUrl);
  const displayName = (input.displayName || "").slice(0, 80);
  const maxPeers = clampMaxPeers(input.maxPeers);

  const existing = getRoom(input.roomId);
  if (existing) {
    // Idempotent re-register on host reconnect — only if the secret matches.
    if (existing.room_secret !== input.roomSecret) return { ok: false, reason: "exists" };
    getDb()
      .query(
        "UPDATE rooms SET status='open', display_name=?, reachability=?, advertised_url=?, max_peers=?, updated_at=?, last_heartbeat=? WHERE id=?",
      )
      .run(displayName, reachability, advertised, maxPeers, now, now, input.roomId);
    return { ok: true };
  }

  const count = getDb().query("SELECT COUNT(*) c FROM rooms WHERE status='open'").get() as { c: number };
  if (count.c >= env.maxRooms) return { ok: false, reason: "capacity" };

  getDb()
    .query(
      "INSERT INTO rooms (id, room_secret, display_name, reachability, advertised_url, max_peers, status, created_at, updated_at, last_heartbeat) VALUES (?,?,?,?,?,?, 'open', ?,?,?)",
    )
    .run(input.roomId, input.roomSecret, displayName, reachability, advertised, maxPeers, now, now, now);
  return { ok: true };
}

export function heartbeatRoom(
  roomId: string,
  reachability?: string,
  advertisedUrl?: string | null,
  maxPeers?: number,
): boolean {
  const room = getRoom(roomId);
  if (!room || room.status === "closed") return false;
  const now = Math.floor(Date.now() / 1000);
  getDb()
    .query("UPDATE rooms SET last_heartbeat=?, reachability=?, advertised_url=?, max_peers=?, updated_at=? WHERE id=?")
    .run(
      now,
      reachability === "direct" ? "direct" : reachability === "relay-only" ? "relay-only" : room.reachability,
      advertisedUrl !== undefined ? sanitizeAdvertisedUrl(advertisedUrl) : room.advertised_url,
      maxPeers !== undefined ? clampMaxPeers(maxPeers) : room.max_peers,
      now,
      roomId,
    );
  return true;
}

export function closeRoom(roomId: string): void {
  getDb().query("UPDATE rooms SET status='closed', updated_at=? WHERE id=?").run(Math.floor(Date.now() / 1000), roomId);
}

/** Only accept ws/wss URLs with a host — never file:/gopher:/etc. */
function sanitizeAdvertisedUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== "string" || url.length > 512) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "ws:" && u.protocol !== "wss:") return null;
    if (!u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}
