import { getDb } from "../db/connection";

export function isBanned(roomId: string, peerPub: string): boolean {
  return !!getDb().query("SELECT 1 FROM bans WHERE room_id=? AND peer_pub=?").get(roomId, peerPub);
}

export function addBan(roomId: string, peerPub: string, ipHash: string, reason: string): void {
  getDb()
    .query(
      "INSERT OR IGNORE INTO bans (id, room_id, peer_pub, ip_hash, reason, banned_at) VALUES (?,?,?,?,?,?)",
    )
    .run(crypto.randomUUID(), roomId, peerPub, ipHash, reason.slice(0, 280), Math.floor(Date.now() / 1000));
}
