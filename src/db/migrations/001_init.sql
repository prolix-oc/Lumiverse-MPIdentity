-- Lumiverse Multiplayer Identity Server — initial schema.
-- A thin attestation + rendezvous + avatar host. NOT a full Lumiverse.

-- A room registered by a host. `room_secret` is the host-chosen per-room MAC
-- key (credential-grade): the server holds it to verify host tokens and to mint
-- direct-connect tokens the host can verify offline. NEVER returned by any API.
CREATE TABLE rooms (
  id              TEXT PRIMARY KEY,                         -- host-generated UUID
  room_secret     TEXT NOT NULL,                            -- hex HMAC key (secret)
  display_name    TEXT NOT NULL DEFAULT '',
  reachability    TEXT NOT NULL DEFAULT 'relay-only',       -- 'relay-only' | 'direct'
  advertised_url  TEXT,                                     -- host wss URL for direct, if any
  status          TEXT NOT NULL DEFAULT 'open',             -- 'open' | 'closed'
  created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at      INTEGER NOT NULL DEFAULT (unixepoch()),
  last_heartbeat  INTEGER NOT NULL DEFAULT (unixepoch())
);

-- A peer admitted to a room (created atomically when an invite is redeemed).
CREATE TABLE members (
  id            TEXT PRIMARY KEY,                           -- server-generated member id
  room_id       TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  peer_pub      TEXT NOT NULL,                              -- peer ephemeral public id (hex), binds the token
  display_name  TEXT NOT NULL DEFAULT '',                   -- peer-supplied, UNTRUSTED
  status        TEXT NOT NULL DEFAULT 'active',             -- 'active' | 'left' | 'kicked'
  ip_hash       TEXT NOT NULL DEFAULT '',                   -- SHA-256(salt||ip), for abuse controls
  joined_at     INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen     INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_members_room ON members(room_id, status);

-- Rolling one-time-use invite codes. Stored ONLY as a SHA-256 hash of the
-- 128-bit code (the code's own entropy makes salting unnecessary).
CREATE TABLE invite_codes (
  id                 TEXT PRIMARY KEY,
  room_id            TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  code_hash          TEXT NOT NULL UNIQUE,                  -- SHA-256(code) hex
  created_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at         INTEGER NOT NULL,
  consumed_at        INTEGER,                               -- null until redeemed
  consumed_by_member TEXT,
  revoked            INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_invite_room ON invite_codes(room_id);

-- Per-room ban list, keyed by the stable peer public id (and IP hash).
CREATE TABLE bans (
  id         TEXT PRIMARY KEY,
  room_id    TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  peer_pub   TEXT NOT NULL,
  ip_hash    TEXT NOT NULL DEFAULT '',
  reason     TEXT NOT NULL DEFAULT '',
  banned_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX idx_bans_peer ON bans(room_id, peer_pub);

-- Replay-protection store for one-shot token ids (jti). Swept by expiry.
CREATE TABLE nonces (
  jti        TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_nonces_exp ON nonces(expires_at);

-- Re-encoded WebP avatars, content-addressed. Scoped + expiring to a room.
CREATE TABLE avatars (
  hash       TEXT PRIMARY KEY,                              -- SHA-256(reencoded webp) hex
  room_id    TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id  TEXT,
  bytes_len  INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_avatars_room ON avatars(room_id);
