/**
 * Builds the JoinGrant returned to a peer on both first join (`/join`) and
 * reconnect (`/reconnect`):
 *   - a short-lived PEER token (relay access, server-secret signed)
 *   - a long-lived RECONNECT token (durable, revocable; lets the peer re-mint a
 *     fresh grant later without consuming another one-time invite code)
 *   - relay transport, plus a short-lived DIRECT token when the host advertises
 *     direct reachability (room-secret signed, host-verifiable offline)
 *
 * The peer + reconnect tokens are distinct TYPES signed with the same key, so a
 * reconnect token can never be replayed on the relay (which only accepts
 * `typ:"peer"`) and vice-versa — key/type confusion is structurally impossible.
 */

import { env } from "../env";
import { mintToken } from "../crypto/tokens";
import { getServerSecret } from "../crypto/identity";
import { getRoom, getRoomSecret } from "./rooms.service";

export interface PeerGrant {
  roomId: string;
  memberId: string;
  peerToken: string;
  reconnectToken: string;
  transport: {
    relay: { url: string; expiresAt: number };
    direct?: { url: string; directToken: string; expiresAt: number };
  };
}

export async function buildPeerGrant(roomId: string, memberId: string, peerPub: string): Promise<PeerGrant> {
  const now = Math.floor(Date.now() / 1000);
  const server = getServerSecret();

  const peerExp = now + env.peerTokenTtlSeconds;
  const peerToken = await mintToken(
    {
      typ: "peer",
      aud: env.publicUrl,
      rid: roomId,
      mid: memberId,
      pub: peerPub,
      cap: ["chat", "persona", "avatar"],
      exp: peerExp,
    },
    server,
  );

  const reconnectExp = now + env.reconnectTokenTtlSeconds;
  const reconnectToken = await mintToken(
    { typ: "reconnect", aud: env.publicUrl, rid: roomId, mid: memberId, pub: peerPub, exp: reconnectExp },
    server,
  );

  const transport: PeerGrant["transport"] = { relay: { url: env.relayUrl, expiresAt: peerExp } };

  const room = getRoom(roomId);
  if (room?.reachability === "direct" && room.advertised_url) {
    const roomSecret = getRoomSecret(roomId);
    if (roomSecret) {
      const directExp = now + env.directTokenTtlSeconds;
      const directToken = await mintToken(
        { typ: "relay-direct", aud: `mpid-direct:${roomId}`, rid: roomId, mid: memberId, pub: peerPub, exp: directExp },
        roomSecret,
      );
      transport.direct = { url: room.advertised_url, directToken, expiresAt: directExp };
    }
  }

  return { roomId, memberId, peerToken, reconnectToken, transport };
}
