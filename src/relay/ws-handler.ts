import type { Server, WebSocketHandler } from "bun";
import { env } from "../env";
import { peekClaims, verifyToken } from "../crypto/tokens";
import { getRoom, getRoomSecret } from "../services/rooms.service";
import { getServerSecret } from "../crypto/identity";
import { getMember, isMemberActive } from "../services/members.service";
import { isBanned } from "../services/bans.service";
import * as hub from "./hub";
import type { RelaySocketData, RelayWS } from "./hub";
import { parseFrame, serializeFrame } from "./protocol";

// Per-IP connection cap (DoS guard).
const ipConns = new Map<string, number>();
function incIp(ip: string): boolean {
  const n = (ipConns.get(ip) ?? 0) + 1;
  if (n > env.maxConnPerIp) return false;
  ipConns.set(ip, n);
  return true;
}
function decIp(ip: string): void {
  const n = (ipConns.get(ip) ?? 1) - 1;
  if (n <= 0) ipConns.delete(ip);
  else ipConns.set(ip, n);
}

function clientIp(req: Request, server: Server<RelaySocketData>): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return server.requestIP(req)?.address || "unknown";
}

/**
 * Authenticate + upgrade a /relay connection. Hosts present a host token
 * (verified with the room secret); peers present a peer token (verified with
 * the server secret) and must still be an active, non-banned member. The
 * room/member identity is taken ENTIRELY from the verified token.
 */
export async function handleRelayUpgrade(req: Request, server: Server<RelaySocketData>): Promise<Response | undefined> {
  const url = new URL(req.url);
  const token = url.searchParams.get("token") || "";
  const role = url.searchParams.get("role");
  const ip = clientIp(req, server);

  const peek = peekClaims(token);
  if (!peek?.rid) return new Response("unauthorized", { status: 401 });

  let data: RelaySocketData | null = null;

  if (role === "host" && peek.typ === "host") {
    const secret = getRoomSecret(peek.rid);
    if (!secret) return new Response("unauthorized", { status: 401 });
    const claims = await verifyToken(token, secret, { aud: env.publicUrl, typ: "host", rid: peek.rid });
    if (!claims) return new Response("unauthorized", { status: 401 });
    const room = getRoom(peek.rid);
    if (!room || room.status !== "open") return new Response("forbidden", { status: 403 });
    data = { kind: "host", roomId: peek.rid, ip };
  } else if (role === "peer" && peek.typ === "peer") {
    const claims = await verifyToken(token, getServerSecret(), { aud: env.publicUrl, typ: "peer", rid: peek.rid });
    if (!claims?.mid) return new Response("unauthorized", { status: 401 });
    const member = getMember(claims.mid);
    if (!member || member.status !== "active") return new Response("forbidden", { status: 403 });
    if (isBanned(peek.rid, member.peer_pub)) return new Response("forbidden", { status: 403 });
    data = { kind: "peer", roomId: peek.rid, memberId: claims.mid, ip };
  } else {
    return new Response("unauthorized", { status: 401 });
  }

  if (!incIp(ip)) return new Response("too many connections", { status: 429 });

  const upgraded = server.upgrade(req, { data });
  if (!upgraded) {
    decIp(ip);
    return new Response("upgrade failed", { status: 400 });
  }
  return undefined; // handled
}

export const relayWebSocket: WebSocketHandler<RelaySocketData> = {
  open(ws: RelayWS) {
    if (ws.data.kind === "host") hub.attachHost(ws);
    else hub.attachPeer(ws);
  },
  message(ws: RelayWS, message) {
    const raw = typeof message === "string" ? message : message.toString();
    const frame = parseFrame(raw);
    if (!frame) return;

    // Control frames are connection-local: handled by the relay, NEVER routed
    // into the room. Reply to an app-level keepalive ping with a pong (lets a
    // host/peer detect a half-open/dead connection and reconnect). Dropping all
    // other inbound ctrl frames also stops a peer from forging host-bound
    // control signals (e.g. a spoofed invite_consumed).
    if (frame.t === "ctrl") {
      if ((frame.d as { type?: string } | null)?.type === "ping") {
        try {
          ws.send(serializeFrame({ v: 1, t: "ctrl", d: { type: "pong" } }));
        } catch {
          /* socket closing */
        }
      }
      return;
    }

    if (ws.data.kind === "peer") {
      // Re-check membership on every frame so a mid-session kick/ban is enforced.
      if (!ws.data.memberId || !isMemberActive(ws.data.memberId)) {
        ws.close(1008, "removed");
        return;
      }
      hub.routePeerToHost(ws, frame);
    } else {
      hub.routeHostToPeers(ws, frame);
    }
  },
  close(ws: RelayWS) {
    hub.detach(ws);
    decIp(ws.data.ip);
  },
};
