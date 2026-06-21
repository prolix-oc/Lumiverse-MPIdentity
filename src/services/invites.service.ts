import { getDb } from "../db/connection";
import { env } from "../env";
import { generateInviteCode, hashCode } from "../crypto/codes";

/** Cap on simultaneously-live (unconsumed, unexpired) codes per room. */
const MAX_LIVE_CODES = 5;

export async function createInvite(roomId: string): Promise<{ code: string; expiresAt: number } | { error: "too_many" }> {
  const now = Math.floor(Date.now() / 1000);
  const live = getDb()
    .query("SELECT COUNT(*) c FROM invite_codes WHERE room_id=? AND consumed_at IS NULL AND revoked=0 AND expires_at>?")
    .get(roomId, now) as { c: number };
  if (live.c >= MAX_LIVE_CODES) return { error: "too_many" };

  const { code, codeHash } = await generateInviteCode();
  const expiresAt = now + env.inviteTtlSeconds;
  getDb()
    .query("INSERT INTO invite_codes (id, room_id, code_hash, created_at, expires_at) VALUES (?,?,?,?,?)")
    .run(crypto.randomUUID(), roomId, codeHash, now, expiresAt);
  return { code, expiresAt };
}

export function revokeInvite(roomId: string, inviteId: string): boolean {
  const res = getDb().query("UPDATE invite_codes SET revoked=1 WHERE id=? AND room_id=?").run(inviteId, roomId);
  return res.changes === 1;
}

class RedeemError extends Error {
  constructor(public reason: "invalid" | "banned" | "full") {
    super(reason);
  }
}

export type RedeemResult =
  | { ok: true; roomId: string; memberId: string }
  | { ok: false; reason: "invalid" | "banned" | "full" };

/**
 * Redeem a one-time code: atomically claim it and create the member in a single
 * transaction. Any post-claim rejection THROWS so the claim rolls back, leaving
 * the code re-usable only if it was never validly consumed.
 */
export async function redeemInvite(
  code: string,
  peerPub: string,
  displayName: string,
  ipHash: string,
): Promise<RedeemResult> {
  const codeHash = await hashCode(code);
  const now = Math.floor(Date.now() / 1000);
  const db = getDb();

  try {
    const result = db.transaction(() => {
      // Atomic single-use claim — only one redemption can flip consumed_at.
      const claim = db
        .query(
          "UPDATE invite_codes SET consumed_at=? WHERE code_hash=? AND consumed_at IS NULL AND revoked=0 AND expires_at>?",
        )
        .run(now, codeHash, now);
      if (claim.changes !== 1) throw new RedeemError("invalid");

      const inv = db.query("SELECT id, room_id FROM invite_codes WHERE code_hash=?").get(codeHash) as {
        id: string;
        room_id: string;
      };
      const room = db.query("SELECT status, max_peers FROM rooms WHERE id=?").get(inv.room_id) as {
        status: string;
        max_peers: number;
      } | null;
      if (!room || room.status !== "open") throw new RedeemError("invalid");
      if (db.query("SELECT 1 FROM bans WHERE room_id=? AND peer_pub=?").get(inv.room_id, peerPub)) {
        throw new RedeemError("banned");
      }
      const cnt = db.query("SELECT COUNT(*) c FROM members WHERE room_id=? AND status='active'").get(inv.room_id) as {
        c: number;
      };
      // Honour the host's own maxPeers (mirrored from registration), capped by the
      // server limit — so a code isn't consumed for a peer the host will refuse.
      const cap = Math.min(room.max_peers || env.roomCapacity, env.roomCapacity);
      if (cnt.c >= cap) throw new RedeemError("full");

      const memberId = crypto.randomUUID();
      db.query(
        "INSERT INTO members (id, room_id, peer_pub, display_name, status, ip_hash, joined_at, last_seen) VALUES (?,?,?,?, 'active', ?,?,?)",
      ).run(memberId, inv.room_id, peerPub, displayName.slice(0, 64), ipHash, now, now);
      db.query("UPDATE invite_codes SET consumed_by_member=? WHERE id=?").run(memberId, inv.id);

      return { ok: true as const, roomId: inv.room_id, memberId };
    })();
    return result;
  } catch (e) {
    if (e instanceof RedeemError) return { ok: false, reason: e.reason };
    throw e;
  }
}

export function sweepInvites(): void {
  try {
    getDb()
      .query("DELETE FROM invite_codes WHERE expires_at < ? OR consumed_at IS NOT NULL OR revoked=1")
      .run(Math.floor(Date.now() / 1000) - 3600);
  } catch {
    // best-effort
  }
}
