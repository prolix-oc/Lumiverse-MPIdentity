import type { TokenClaims } from "./crypto/tokens";

/** Hono context variables set by the auth middleware. */
export type AppEnv = {
  Variables: {
    claims: TokenClaims;
    roomId: string;
  };
};
