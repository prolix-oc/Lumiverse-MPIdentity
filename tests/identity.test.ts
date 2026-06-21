/**
 * Identity Server control plane: room registration, host-token auth, invite
 * minting, the JoinGrant, and single-use invite enforcement — driven through
 * the real Hono app + middleware + token verification.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { app } from "../src/app";
import { env } from "../src/env";
import { initDatabase } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";
import { initServerIdentity } from "../src/crypto/identity";
import { mintToken } from "../src/crypto/tokens";
import { bytesToHex } from "../src/crypto/hex";
import { kickMember } from "../src/services/members.service";

beforeAll(async () => {
  await initServerIdentity();
  const db = initDatabase(":memory:");
  await runMigrations(db);
});

function req(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token) headers["authorization"] = `Bearer ${opts.token}`;
  return app.fetch(
    new Request(`${env.publicUrl}${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
    { server: {} },
  );
}

function newSecret(): { hex: string; bytes: Uint8Array } {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return { hex: bytesToHex(bytes), bytes };
}

async function hostToken(roomId: string, secret: Uint8Array): Promise<string> {
  return mintToken({ typ: "host", aud: env.publicUrl, rid: roomId, exp: Math.floor(Date.now() / 1000) + 300 }, secret);
}

describe("identity server control plane", () => {
  test("register → host-auth → invite → join → single-use", async () => {
    const roomId = crypto.randomUUID();
    const secret = newSecret();

    expect((await req("POST", "/rooms", { body: { roomId, roomSecret: secret.hex } })).status).toBe(201);

    // a host token signed with the WRONG secret is rejected
    const badInvite = await req("POST", `/rooms/${roomId}/invites`, { token: await hostToken(roomId, newSecret().bytes) });
    expect(badInvite.status).toBe(401);

    // valid host token → mint invite
    const inviteRes = await req("POST", `/rooms/${roomId}/invites`, { token: await hostToken(roomId, secret.bytes) });
    expect(inviteRes.status).toBe(200);
    const { code } = (await inviteRes.json()) as { code: string };
    expect(typeof code).toBe("string");

    // redeem → JoinGrant
    const peerPub = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const joinRes = await req("POST", "/join", { body: { code, peerPub, displayName: "Ada" } });
    expect(joinRes.status).toBe(200);
    const grant = (await joinRes.json()) as any;
    expect(grant.roomId).toBe(roomId);
    expect(typeof grant.peerToken).toBe("string");
    expect(grant.transport.relay.url).toContain("/relay");

    // single-use: the same code cannot be redeemed twice
    const second = await req("POST", "/join", { body: { code, peerPub, displayName: "Eve" } });
    expect(second.status).toBe(403);
  });

  test("reconnect: a durable token re-mints a grant; garbage / kicked are rejected", async () => {
    const roomId = crypto.randomUUID();
    const secret = newSecret();
    expect((await req("POST", "/rooms", { body: { roomId, roomSecret: secret.hex } })).status).toBe(201);

    const inviteRes = await req("POST", `/rooms/${roomId}/invites`, { token: await hostToken(roomId, secret.bytes) });
    const { code } = (await inviteRes.json()) as { code: string };
    const peerPub = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const grant = (await (await req("POST", "/join", { body: { code, peerPub, displayName: "Ada" } })).json()) as any;
    // First join now also issues a durable reconnect token.
    expect(typeof grant.reconnectToken).toBe("string");

    // Exchange it for a FRESH grant — same room + member, new tokens, no code consumed.
    const rc = await req("POST", "/reconnect", { body: { reconnectToken: grant.reconnectToken } });
    expect(rc.status).toBe(200);
    const grant2 = (await rc.json()) as any;
    expect(grant2.roomId).toBe(roomId);
    expect(grant2.memberId).toBe(grant.memberId);
    expect(typeof grant2.peerToken).toBe("string");
    expect(typeof grant2.reconnectToken).toBe("string"); // sliding re-issue

    // Garbage token → 403 (no oracle).
    expect((await req("POST", "/reconnect", { body: { reconnectToken: "nope.nope.nope" } })).status).toBe(403);

    // A kicked member can't reconnect — live membership is re-checked every time.
    kickMember(roomId, grant.memberId);
    expect((await req("POST", "/reconnect", { body: { reconnectToken: grant2.reconnectToken } })).status).toBe(403);
  });

  test("reconnect: a closed room can't be rejoined", async () => {
    const roomId = crypto.randomUUID();
    const secret = newSecret();
    expect((await req("POST", "/rooms", { body: { roomId, roomSecret: secret.hex } })).status).toBe(201);
    const inviteRes = await req("POST", `/rooms/${roomId}/invites`, { token: await hostToken(roomId, secret.bytes) });
    const { code } = (await inviteRes.json()) as { code: string };
    const peerPub = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const grant = (await (await req("POST", "/join", { body: { code, peerPub } })).json()) as any;

    // Host closes the room → reconnect is Gone (410).
    expect((await req("POST", `/rooms/${roomId}/close`, { token: await hostToken(roomId, secret.bytes) })).status).toBe(200);
    expect((await req("POST", "/reconnect", { body: { reconnectToken: grant.reconnectToken } })).status).toBe(410);
  });

  test("redeem honours the host's maxPeers — rejects (without consuming) when full", async () => {
    const roomId = crypto.randomUUID();
    const secret = newSecret();
    // Register with a cap of 1 peer.
    expect((await req("POST", "/rooms", { body: { roomId, roomSecret: secret.hex, maxPeers: 1 } })).status).toBe(201);

    const mintCode = async () =>
      ((await (await req("POST", `/rooms/${roomId}/invites`, { token: await hostToken(roomId, secret.bytes) })).json()) as { code: string }).code;
    const pub = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));

    // First peer fills the room.
    expect((await req("POST", "/join", { body: { code: await mintCode(), peerPub: pub() } })).status).toBe(200);

    // A second peer is refused with 409 (full) — and the code is NOT consumed,
    // so re-attempting yields 409 again (not 403-invalid).
    const code2 = await mintCode();
    expect((await req("POST", "/join", { body: { code: code2, peerPub: pub() } })).status).toBe(409);
    expect((await req("POST", "/join", { body: { code: code2, peerPub: pub() } })).status).toBe(409);
  });

  test("a wrong / malformed code is rejected without leaking validity", async () => {
    const bad = await req("POST", "/join", {
      body: { code: "ZZZZ-ZZZZ-ZZZZ-ZZZZ", peerPub: bytesToHex(crypto.getRandomValues(new Uint8Array(32))) },
    });
    expect(bad.status).toBe(403);
  });

  test("registration is idempotent only with the same secret", async () => {
    const roomId = crypto.randomUUID();
    const a = newSecret();
    expect((await req("POST", "/rooms", { body: { roomId, roomSecret: a.hex } })).status).toBe(201);
    // re-register with same secret → ok
    expect((await req("POST", "/rooms", { body: { roomId, roomSecret: a.hex } })).status).toBe(201);
    // different secret → conflict
    expect((await req("POST", "/rooms", { body: { roomId, roomSecret: newSecret().hex } })).status).toBe(409);
  });

  test("health endpoint", async () => {
    const r = await req("GET", "/healthz");
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).ok).toBe(true);
  });
});
