/**
 * Rolling one-time invite codes. 128 bits of CSPRNG entropy, Crockford base32
 * (no I/L/O/U), grouped for humans. Stored ONLY as SHA-256(normalized code);
 * the high entropy makes the hash non-brute-forceable, so no salt is needed.
 */

import { sha256Hex } from "./hex";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32

function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Forgiving normalization of user-typed codes before hashing/compare. */
export function normalizeCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
    .replace(/U/g, "V");
}

export function hashCode(input: string): Promise<string> {
  return sha256Hex(normalizeCode(input));
}

export async function generateInviteCode(): Promise<{ code: string; codeHash: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(16)); // 128 bits
  const raw = base32Encode(bytes);
  const grouped = (raw.match(/.{1,4}/g) || [raw]).join("-"); // XXXX-XXXX-...
  return { code: grouped, codeHash: await hashCode(grouped) };
}
