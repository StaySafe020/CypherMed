import jwt, { JwtPayload } from "jsonwebtoken";
import { readJwtSecret, sessionStore } from "./siwx";

const JWT_SECRET = readJwtSecret();

/** The claims of a verified access token, or why it was refused. */
export type AccessTokenCheck =
  | { claims: JwtPayload & { walletAddress: string; sid: string } }
  | { error: string };

/**
 * Verifies an access token issued at sign-in (HS256, `type: "access"`) and that its session is still active.
 * Used by the REST middleware and by the Socket.IO handshake, so both accept exactly the same tokens.
 */
export async function checkAccessToken(
  token: string
): Promise<AccessTokenCheck> {
  let decoded: JwtPayload;
  try {
    decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ["HS256"],
    }) as JwtPayload;
  } catch {
    return { error: "Invalid or expired token" };
  }
  if (
    decoded.type !== "access" ||
    typeof decoded.sid !== "string" ||
    typeof decoded.walletAddress !== "string"
  ) {
    return { error: "Invalid or expired token" };
  }
  if (!(await sessionStore.get(decoded.sid))) {
    return { error: "Session expired or revoked" };
  }
  return {
    claims: decoded as JwtPayload & { walletAddress: string; sid: string },
  };
}
