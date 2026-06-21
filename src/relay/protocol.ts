import { Buffer } from "node:buffer";
import { env } from "../env";

/**
 * Relay frame. The server validates ONLY the envelope (version, type, size) and
 * routes by the token-derived room/member — never by fields in `d`. `d` is the
 * opaque application payload (a Lumiverse room event/action) the relay does not
 * interpret. Avatars go over HTTP, not here, so frames stay small.
 */
// Most frames are tiny (chat text). The ceiling accommodates a room-state
// hydration frame that embeds several small compressed-WebP persona avatars
// (data URLs). Operator-tunable via MPID_MAX_FRAME_BYTES (default 512 KB);
// individual peer inputs are capped much lower at the host.
export const MAX_FRAME_BYTES = env.maxFrameBytes;

export type FrameType = "msg" | "persona" | "presence" | "ctrl";
const FRAME_TYPES = new Set<FrameType>(["msg", "persona", "presence", "ctrl"]);

export interface RelayFrame {
  v: 1;
  t: FrameType;
  d: unknown;
  /** host→peer unicast target (memberId); validated against current membership. */
  to?: string;
  /** set by the relay on peer→host frames; never trusted from the client. */
  from?: string;
  seq?: number;
}

export function parseFrame(raw: string): RelayFrame | null {
  if (Buffer.byteLength(raw, "utf8") > MAX_FRAME_BYTES) return null;
  let obj: any;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!obj || obj.v !== 1 || typeof obj.t !== "string" || !FRAME_TYPES.has(obj.t)) return null;
  if (obj.d === undefined) return null;
  const frame: RelayFrame = { v: 1, t: obj.t as FrameType, d: obj.d };
  if (typeof obj.to === "string" && obj.to.length <= 64) frame.to = obj.to;
  if (typeof obj.seq === "number" && Number.isFinite(obj.seq)) frame.seq = obj.seq;
  return frame;
}

export function serializeFrame(frame: RelayFrame): string {
  return JSON.stringify(frame);
}
