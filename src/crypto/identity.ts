/**
 * Server identity: a 32-byte root key persisted to `data/mpidentity.identity`,
 * generated on first run. The server's token-signing secret is derived from it.
 * This is the server's OWN secret (distinct from per-room secrets the hosts
 * register).
 */

import { chmodSync } from "node:fs";
import { join } from "node:path";
import { env } from "../env";
import { bytesToHex, hexToBytes, hmacSha256 } from "./hex";

let _rootKey: Uint8Array | null = null;
let _serverSecret: Uint8Array | null = null;

const IDENTITY_FILE = () => join(env.dataDir, "mpidentity.identity");
const SERVER_SECRET_TAG = new TextEncoder().encode("mpid-server-secret-v1");

export async function initServerIdentity(): Promise<void> {
  const path = IDENTITY_FILE();
  const file = Bun.file(path);
  if (await file.exists()) {
    const hex = (await file.text()).trim();
    _rootKey = hexToBytes(hex);
    if (_rootKey.length !== 32) throw new Error("mpidentity: corrupt identity file");
  } else {
    _rootKey = crypto.getRandomValues(new Uint8Array(32));
    await Bun.write(path, bytesToHex(_rootKey));
    try {
      chmodSync(path, 0o600);
    } catch {
      // non-POSIX filesystem; best-effort
    }
    console.log("[mpid] Generated new server identity. Keep data/mpidentity.identity safe.");
  }
  // Derive the token-signing secret (domain-separated from the root key).
  _serverSecret = await hmacSha256(_rootKey, SERVER_SECRET_TAG);
}

/** The server's token-signing secret (for peer tokens). */
export function getServerSecret(): Uint8Array {
  if (!_serverSecret) throw new Error("server identity not initialized");
  return _serverSecret;
}
