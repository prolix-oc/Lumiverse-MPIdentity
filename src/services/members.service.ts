import { getDb } from "../db/connection";

export interface MemberRow {
  id: string;
  room_id: string;
  peer_pub: string;
  display_name: string;
  status: string;
  ip_hash: string;
}

export function getMember(memberId: string): MemberRow | null {
  return (getDb().query("SELECT * FROM members WHERE id = ?").get(memberId) as MemberRow) ?? null;
}

export function activeMemberCount(roomId: string): number {
  return (getDb().query("SELECT COUNT(*) c FROM members WHERE room_id=? AND status='active'").get(roomId) as { c: number }).c;
}

export function touchMember(memberId: string): void {
  getDb().query("UPDATE members SET last_seen=? WHERE id=?").run(Math.floor(Date.now() / 1000), memberId);
}

export function kickMember(roomId: string, memberId: string): boolean {
  const res = getDb()
    .query("UPDATE members SET status='kicked' WHERE id=? AND room_id=?")
    .run(memberId, roomId);
  return res.changes === 1;
}

export function isMemberActive(memberId: string): boolean {
  const m = getMember(memberId);
  return !!m && m.status === "active";
}
