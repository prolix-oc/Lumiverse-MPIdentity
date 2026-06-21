import { getDb } from "../db/connection";

/** Atomically record a one-shot token id. Returns false if already seen (replay). */
export function consumeJti(jti: string, expiresAt: number): boolean {
  try {
    const res = getDb()
      .query("INSERT INTO nonces (jti, expires_at) VALUES (?, ?)")
      .run(jti, expiresAt);
    return res.changes === 1;
  } catch {
    return false; // UNIQUE violation = replay
  }
}

export function sweepNonces(): void {
  try {
    getDb().query("DELETE FROM nonces WHERE expires_at < ?").run(Math.floor(Date.now() / 1000));
  } catch {
    // best-effort
  }
}
