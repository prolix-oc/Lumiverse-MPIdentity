import type { ServerWebSocket } from "bun";
import { serializeFrame, type RelayFrame } from "./protocol";
import { env } from "../env";

export interface RelaySocketData {
  kind: "host" | "peer";
  roomId: string;
  memberId?: string;
  ip: string;
}

export type RelayWS = ServerWebSocket<RelaySocketData>;

interface RoomRelay {
  host: RelayWS | null;
  peers: Map<string, RelayWS>;
}

const rooms = new Map<string, RoomRelay>();

/** Past this much buffered data, the consumer is too slow → drop the socket.
 *  Kept well above a single max frame so a legit hydration burst isn't culled. */
const HIGH_WATER_BYTES = Math.max(2 * 1024 * 1024, env.maxFrameBytes * 4);

function room(roomId: string): RoomRelay {
  let r = rooms.get(roomId);
  if (!r) {
    r = { host: null, peers: new Map() };
    rooms.set(roomId, r);
  }
  return r;
}

export function attachHost(ws: RelayWS): void {
  const r = room(ws.data.roomId);
  if (r.host && r.host !== ws) {
    try {
      r.host.close(1000, "superseded");
    } catch {
      /* already closed */
    }
  }
  r.host = ws;
}

export function attachPeer(ws: RelayWS): void {
  if (!ws.data.memberId) return;
  room(ws.data.roomId).peers.set(ws.data.memberId, ws);
}

export function detach(ws: RelayWS): void {
  const r = rooms.get(ws.data.roomId);
  if (!r) return;
  if (ws.data.kind === "host" && r.host === ws) r.host = null;
  if (ws.data.kind === "peer" && ws.data.memberId && r.peers.get(ws.data.memberId) === ws) {
    r.peers.delete(ws.data.memberId);
  }
  if (!r.host && r.peers.size === 0) rooms.delete(ws.data.roomId);
}

function safeSend(ws: RelayWS, data: string): void {
  try {
    if (ws.getBufferedAmount() > HIGH_WATER_BYTES) {
      ws.close(1009, "backpressure");
      return;
    }
    ws.send(data);
  } catch {
    /* socket closing */
  }
}

/** Peer → host upstream. Stamps `from` so the host knows the sender. */
export function routePeerToHost(ws: RelayWS, frame: RelayFrame): void {
  const r = rooms.get(ws.data.roomId);
  if (!r?.host) return; // no host connected → drop
  frame.from = ws.data.memberId;
  safeSend(r.host, serializeFrame(frame));
}

/** Host → peers. Unicast when `to` is a current member, else broadcast. */
export function routeHostToPeers(ws: RelayWS, frame: RelayFrame): void {
  const r = rooms.get(ws.data.roomId);
  if (!r) return;
  if (frame.to) {
    const peer = r.peers.get(frame.to); // only ever a CURRENT member of this room
    if (peer) safeSend(peer, serializeFrame(frame));
    return;
  }
  for (const peer of r.peers.values()) safeSend(peer, serializeFrame(frame));
}

/** Push a server-originated control frame to the room's host socket (if any). */
export function notifyHost(roomId: string, frame: RelayFrame): void {
  const host = rooms.get(roomId)?.host;
  if (host) safeSend(host, serializeFrame(frame));
}

/** Force-close a member's relay socket (kick/ban propagation from the host). */
export function disconnectMember(roomId: string, memberId: string): void {
  const peer = rooms.get(roomId)?.peers.get(memberId);
  if (peer) {
    try {
      peer.close(1008, "removed");
    } catch {
      /* already closed */
    }
  }
}
