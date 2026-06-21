/**
 * Compact HMAC tokens (JWS-shaped `header.payload.sig`, HS256 only).
 *
 * Security:
 *  - HS256 only. The `alg` header is IGNORED on verify — the verifying key is
 *    selected by token TYPE (and room), never by the token's self-description,
 *    so `alg:"none"`/key-confusion is structurally impossible.
 *  - Signature verified (constant-time) BEFORE the payload is trusted.
 *  - `exp` enforced; `iat` bounded (±60s) to reject post-dated tokens.
 *  - `aud` must match the expected audience.
 *  - One-shot tokens additionally consume their `jti` via the nonce store
 *    (handled by the caller, not here, to keep verification pure).
 *
 * Key selection:
 *  - host / relay-direct tokens are signed with the ROOM secret (so the host
 *    can verify a direct token offline with its own derived room secret).
 *  - peer tokens are signed with the SERVER secret.
 */

import { Buffer } from "node:buffer";
import { constantTimeEqual, hmacSha256 } from "./hex";

export type TokenType = "host" | "peer" | "relay-direct" | "reconnect";
const MAX_TOKEN_LENGTH = 4096;
const CLOCK_SKEW_SECONDS = 60;

export interface TokenClaims {
  typ: TokenType;
  aud: string;
  rid: string;
  mid?: string;
  pub?: string;
  cap?: string[];
  iat: number;
  exp: number;
  jti: string;
}

function b64urlStr(s: string): string {
  return Buffer.from(s, "utf8").toString("base64url");
}
function b64urlBytes(b: Uint8Array): string {
  return Buffer.from(b).toString("base64url");
}
function fromB64urlStr(s: string): string {
  return Buffer.from(s, "base64url").toString("utf8");
}
function fromB64urlBytes(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, "base64url"));
}

export async function mintToken(
  claims: Omit<TokenClaims, "iat" | "exp" | "jti"> & { iat?: number; exp: number; jti?: string },
  signingKey: Uint8Array,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: TokenClaims = {
    ...claims,
    iat: claims.iat ?? now,
    exp: claims.exp,
    jti: claims.jti ?? crypto.randomUUID(),
  };
  const header = { alg: "HS256", typ: "mpid" };
  const signingInput = `${b64urlStr(JSON.stringify(header))}.${b64urlStr(JSON.stringify(payload))}`;
  const sig = await hmacSha256(signingKey, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64urlBytes(sig)}`;
}

/** Read claims WITHOUT verifying — only for selecting the verification key. */
export function peekClaims(token: unknown): { typ?: string; rid?: string } | null {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(fromB64urlStr(parts[1])) as Record<string, unknown>;
    return { typ: typeof claims.typ === "string" ? claims.typ : undefined, rid: typeof claims.rid === "string" ? claims.rid : undefined };
  } catch {
    return null;
  }
}

export async function verifyToken(
  token: unknown,
  signingKey: Uint8Array,
  opts: { aud: string; typ: TokenType; rid?: string },
): Promise<TokenClaims | null> {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  if (!h || !p || !s) return null;

  const signingInput = `${h}.${p}`;
  const expectedSig = await hmacSha256(signingKey, new TextEncoder().encode(signingInput));
  let providedSig: Uint8Array;
  try {
    providedSig = fromB64urlBytes(s);
  } catch {
    return null;
  }
  if (!constantTimeEqual(providedSig, expectedSig)) return null;

  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(fromB64urlStr(p)) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (claims.typ !== opts.typ) return null;
  if (claims.aud !== opts.aud) return null;
  if (typeof claims.rid !== "string") return null;
  if (opts.rid && claims.rid !== opts.rid) return null;
  if (typeof claims.exp !== "number" || typeof claims.iat !== "number") return null;
  if (typeof claims.jti !== "string") return null;

  const now = Math.floor(Date.now() / 1000);
  if (now >= claims.exp) return null;
  if (claims.iat > now + CLOCK_SKEW_SECONDS) return null;

  return claims as unknown as TokenClaims;
}
