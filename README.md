# Lumiverse Multiplayer Identity Server

A thin, hardened rendezvous service for Lumiverse multiplayer rooms. It does
**only** four things — it is NOT a full Lumiverse:

1. **Attestation / registration** — hosts register a room (proving control via a
   per-room HMAC secret); the server can then vouch for admitted peers.
2. **Rolling one-time invite codes** — 128-bit codes, hashed at rest, single-use
   via an atomic claim, expiring + revocable.
3. **Relay transport** — a dumb authenticated pipe between a host (outbound
   connection — no inbound exposure needed) and its peers.
4. **Avatar hosting** — peer avatars re-encoded through `sharp` to WebP
   (destroying any embedded payload) and served content-addressed.

## Run

```bash
bun install
cp .env.example .env      # set MPID_PUBLIC_URL etc.
bun run start             # or: bun run dev
bun test                  # control-plane tests
```

**Official instance:** `https://mp-attest.lumiverse.chat` (cloud + nginx
reverse proxy with TLS termination) — the default a Lumiverse host points at
unless `MPIDENTITY_URL` overrides it.

**Production:** the relay carries bearer tokens + chat frames, so the server
MUST sit behind a TLS-terminating proxy (`wss://` / `https://`). It does not
provision certificates itself; it trusts `x-forwarded-*` like a standard
reverse-proxied service.

### Deployment checklist (required for remote play to work)

1. **Set `MPID_PUBLIC_URL` to the externally-reachable URL**, e.g.
   `MPID_PUBLIC_URL=https://mp-attest.lumiverse.chat`. This is the token
   **audience** — if it's left at the localhost default, host tokens fail to
   verify (401) and the advertised relay URL points at `localhost`. The server
   logs a loud warning at boot if it's unset.

2. **nginx MUST proxy WebSocket upgrades** for `/relay` (otherwise the relay
   handshake fails with `1002 Expected 101`):

   ```nginx
   map $http_upgrade $connection_upgrade { default upgrade; '' close; }

   server {
     server_name mp-attest.lumiverse.chat;
     location / {
       proxy_pass http://127.0.0.1:8787;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection $connection_upgrade;   # <-- WS upgrade
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_read_timeout 3600s;                          # long-lived relay
     }
     # ... TLS (listen 443 ssl; certs) ...
   }
   ```

3. Optionally set `MPID_TRUSTED_ORIGINS` (comma-separated) if browsers call the
   server cross-origin (e.g. direct avatar fetches).

## Trust model (honest)

True remote attestation is impossible for self-hosted open-source software, so
this is **authenticated rendezvous with possession-based admission**, not
attestation of an unmodified client:

- **Host ↔ server:** the host derives a per-room secret from its Lumiverse
  identity key and registers it. Host actions are authenticated by HS256 tokens
  signed with that secret (the `alg` header is ignored; the key is chosen by
  token type). The server can mint **direct-connect tokens** the host verifies
  offline with the same secret.
- **Peer ↔ server:** a peer is admitted only by redeeming a valid one-time
  invite; it then holds a server-signed peer token bound to an ephemeral key.
- **Enforcement:** per-room ban list, room capacity (8), per-IP connection caps,
  invite brute-force lockout, replay protection via a `jti` nonce store, and
  per-frame membership re-checks on the relay.

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/rooms` | none¹ | register / re-register a room |
| POST | `/rooms/:id/heartbeat` | host token | liveness + reachability |
| POST | `/rooms/:id/close` | host token | close |
| POST | `/rooms/:id/invites` | host token | mint a one-time code |
| DELETE | `/rooms/:id/invites/:inviteId` | host token | revoke |
| POST | `/join` | none | redeem a code → JoinGrant (+ reconnect token) |
| POST | `/reconnect` | reconnect token² | rejoin a joined room → fresh JoinGrant |
| POST | `/rooms/:id/avatars` | peer token | upload (re-encoded to WebP) |
| GET | `/avatars/:hash` | none | serve avatar |
| WS | `/relay?token=…&role=host\|peer` | host/peer token | transport |
| GET | `/healthz` | none | health |

¹ Registration carries no token (the room doesn't exist yet); it's rate-limited
and capped, and all subsequent control requires a host token.

² The durable reconnect token is issued in the JoinGrant on first `/join`. It
lets a peer rejoin a room they already joined without consuming a new invite
code. It's long-lived (default 30 days, sliding) but REVOCABLE: `/reconnect`
re-checks live membership + ban state + room status on every call, so a
kick/ban/close revokes it immediately. It's a distinct token type from the peer
(relay) token, so it can't be replayed on the relay and vice-versa.
