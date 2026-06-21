-- Per-room participant cap, mirrored from the host's room settings so the server
-- can reject a redemption BEFORE consuming the one-time code when the host's room
-- is already full (otherwise a code is spent on a peer the host will refuse).
ALTER TABLE rooms ADD COLUMN max_peers INTEGER NOT NULL DEFAULT 8;
