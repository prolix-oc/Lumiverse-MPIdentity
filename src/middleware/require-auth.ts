import type { MiddlewareHandler } from "hono";
import { env } from "../env";
import type { AppEnv } from "../types";
import { peekClaims, verifyToken, type TokenType } from "../crypto/tokens";
import { getRoomSecret } from "../services/rooms.service";
import { getServerSecret } from "../crypto/identity";

function bearer(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/**
 * Bearer-token auth. The verification key is chosen by the REQUIRED token type
 * (and room), never by the token's own header:
 *  - "host" / "relay-direct" → the room's registered secret
 *  - "peer"                  → the server secret
 */
export function requireToken(requiredTyp: TokenType): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = bearer(c.req.header("authorization"));
    if (!token) return c.json({ error: "unauthorized" }, 401);

    const peek = peekClaims(token);
    if (!peek?.rid || peek.typ !== requiredTyp) return c.json({ error: "unauthorized" }, 401);

    const key = requiredTyp === "peer" ? getServerSecret() : getRoomSecret(peek.rid);
    if (!key) return c.json({ error: "unauthorized" }, 401);

    const claims = await verifyToken(token, key, { aud: env.publicUrl, typ: requiredTyp, rid: peek.rid });
    if (!claims) return c.json({ error: "unauthorized" }, 401);

    c.set("claims", claims);
    c.set("roomId", claims.rid);
    return next();
  };
}
