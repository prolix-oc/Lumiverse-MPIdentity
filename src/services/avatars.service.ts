import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { getDb } from "../db/connection";
import { env } from "../env";
import { sha256, bytesToHex } from "../crypto/hex";

const MAX_DIM = 256;
const WEBP_QUALITY = 80;
const AVATAR_TTL_SECONDS = 24 * 60 * 60;
const avatarDir = () => join(env.dataDir, "avatars");

export type StoreResult = { ok: true; hash: string } | { ok: false; reason: "rejected" | "decode" };

/**
 * Re-decode + re-encode the upload through sharp. The re-encoded WebP is what we
 * store — any payload embedded in the original (polyglot, EXIF, SVG script) is
 * destroyed. SVG/XML/text headers are rejected up front (sharp can render SVG).
 */
export async function storeAvatar(roomId: string, memberId: string, input: Uint8Array): Promise<StoreResult> {
  if (looksLikeTextOrSvg(input)) return { ok: false, reason: "rejected" };

  // sharp is a heavy native optional dep — imported lazily so the server boots
  // (relay + control plane work) even where the native binary is unavailable.
  let sharp: typeof import("sharp");
  try {
    sharp = (await import("sharp")).default as unknown as typeof import("sharp");
  } catch {
    return { ok: false, reason: "decode" };
  }

  let webp: Buffer;
  try {
    webp = await sharp(input, { limitInputPixels: 4096 * 4096, failOn: "error" })
      .rotate()
      .resize(MAX_DIM, MAX_DIM, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
  } catch {
    return { ok: false, reason: "decode" };
  }

  const bytes = new Uint8Array(webp);
  const hash = bytesToHex(await sha256(bytes));
  mkdirSync(avatarDir(), { recursive: true });
  await Bun.write(join(avatarDir(), `${hash}.webp`), bytes);

  const now = Math.floor(Date.now() / 1000);
  getDb()
    .query(
      "INSERT OR REPLACE INTO avatars (hash, room_id, member_id, bytes_len, created_at, expires_at) VALUES (?,?,?,?,?,?)",
    )
    .run(hash, roomId, memberId, bytes.length, now, now + AVATAR_TTL_SECONDS);
  return { ok: true, hash };
}

export interface AvatarMeta {
  hash: string;
  room_id: string;
  expires_at: number;
}

export function getAvatarMeta(hash: string): AvatarMeta | null {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const row = getDb()
    .query("SELECT hash, room_id, expires_at FROM avatars WHERE hash=?")
    .get(hash) as AvatarMeta | null;
  if (!row) return null;
  if (row.expires_at < Math.floor(Date.now() / 1000)) return null;
  return row;
}

export function avatarPath(hash: string): string {
  return join(avatarDir(), `${hash}.webp`);
}

/** Reject anything whose first non-space bytes look like text/markup. */
function looksLikeTextOrSvg(input: Uint8Array): boolean {
  let i = 0;
  while (i < input.length && (input[i] === 0x20 || input[i] === 0x09 || input[i] === 0x0a || input[i] === 0x0d || input[i] === 0xef || input[i] === 0xbb || input[i] === 0xbf)) {
    i++; // skip whitespace + UTF-8 BOM
  }
  // '<' (0x3C) starts SVG/XML/HTML
  return input[i] === 0x3c;
}
