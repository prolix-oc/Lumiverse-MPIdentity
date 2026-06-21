/**
 * Reconnect (refresh) flow: a peer who already joined a room presents their
 * durable reconnect token to obtain a fresh JoinGrant, WITHOUT consuming a new
 * one-time invite code.
 *
 * Security — the reconnect token is long-lived but its POWER is gated by live
 * server state, re-checked on every use:
 *   - signature + type + audience + expiry (verifyToken)
 *   - the member still exists, is `active`, and belongs to the claimed room
 *   - the token's bound peer id matches the member's stored peer id
 *   - the room is still open
 *   - the member is not banned
 * So a kick/ban/room-close revokes reconnect immediately, even though the token
 * itself hasn't expired. It grants nothing beyond what the member already had.
 */

import { verifyToken } from "../crypto/tokens";
import { getServerSecret } from "../crypto/identity";
import { env } from "../env";
import { getMember, touchMember } from "./members.service";
import { getRoom } from "./rooms.service";
import { isBanned } from "./bans.service";

export type ReconnectResult =
  | { ok: true; roomId: string; memberId: string; peerPub: string }
  | { ok: false; reason: "invalid" | "banned" | "closed" };

export async function reconnectMember(reconnectToken: unknown): Promise<ReconnectResult> {
  const claims = await verifyToken(reconnectToken, getServerSecret(), { aud: env.publicUrl, typ: "reconnect" });
  if (!claims?.mid || !claims.rid) return { ok: false, reason: "invalid" };

  const member = getMember(claims.mid);
  if (!member || member.status !== "active" || member.room_id !== claims.rid) {
    return { ok: false, reason: "invalid" };
  }
  // The token is bound to the member's stable peer id — a mismatch means the
  // token was minted for a different identity (or the member was rebuilt).
  if (claims.pub && member.peer_pub !== claims.pub.toLowerCase()) return { ok: false, reason: "invalid" };

  const room = getRoom(claims.rid);
  if (!room || room.status !== "open") return { ok: false, reason: "closed" };
  if (isBanned(claims.rid, member.peer_pub)) return { ok: false, reason: "banned" };

  touchMember(member.id);
  return { ok: true, roomId: claims.rid, memberId: member.id, peerPub: member.peer_pub };
}
