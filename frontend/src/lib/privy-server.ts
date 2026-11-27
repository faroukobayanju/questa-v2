/**
 * QUESTA v2 — Server-Only Privy JWT Verification
 *
 * Uses @privy-io/server-auth to verify `Authorization: Bearer <token>` headers
 * on Next.js API routes and resolve the caller's Privy user + Stellar G... address.
 * NEVER import this file in client components.
 */

import { PrivyClient } from "@privy-io/server-auth";
import { AppError } from "@/lib/errors";
import { extractStellarWallet } from "@/lib/privy-stellar";

export interface VerifiedPrivyUser {
  privyUserId: string;
  stellarAddress: string | null;
  email: string | null;
  twitter: string | null;
}

let cachedClient: PrivyClient | null = null;

function getPrivyServerClient(): PrivyClient {
  if (cachedClient) return cachedClient;

  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  const appSecret = process.env.PRIVY_APP_SECRET;

  if (!appId || !appSecret) {
    throw new AppError({
      code: "PRIVY_AUTH_FAILED",
      userMessage: "Privy server credentials are not configured.",
      retryable: false,
    });
  }

  cachedClient = new PrivyClient(appId, appSecret);
  return cachedClient;
}

function extractBearerToken(req: Request): string {
  const header =
    req.headers.get("authorization") || req.headers.get("Authorization");
  if (!header) {
    throw new AppError({
      code: "UNAUTHORIZED",
      userMessage: "Missing Authorization header.",
      retryable: false,
    });
  }

  const match = header.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) {
    throw new AppError({
      code: "UNAUTHORIZED",
      userMessage: "Invalid Authorization header format.",
      retryable: false,
    });
  }

  return token;
}

/**
 * Verify a Privy Bearer JWT on an incoming Request and return the resolved
 * user identity (Privy user ID, Stellar G... address, email, and Twitter handle).
 * Throws `AppError("UNAUTHORIZED")` if the token is missing, malformed, or invalid.
 */
export async function verifyPrivyRequest(
  req: Request,
): Promise<VerifiedPrivyUser> {
  const token = extractBearerToken(req);
  const client = getPrivyServerClient();

  try {
    const claims = await client.verifyAuthToken(token);
    const user = await client.getUser(claims.userId);

    const linkedAccounts: unknown[] = Array.isArray(user.linkedAccounts)
      ? user.linkedAccounts
      : [];

    const stellarWallet = extractStellarWallet(linkedAccounts);

    let email: string | null = user.email?.address ?? null;
    let twitter: string | null = user.twitter?.username ?? null;

    if (!email || !twitter) {
      for (const item of linkedAccounts) {
        if (!item || typeof item !== "object") continue;
        const acc = item as Record<string, unknown>;
        if (!email && acc.type === "email" && typeof acc.address === "string") {
          email = acc.address;
        }
        if (
          !twitter &&
          acc.type === "twitter_oauth" &&
          typeof acc.username === "string"
        ) {
          twitter = acc.username;
        }
      }
    }

    return {
      privyUserId: user.id,
      stellarAddress: stellarWallet?.address ?? null,
      email,
      twitter,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError({
      code: "UNAUTHORIZED",
      userMessage: "Invalid or expired authentication token.",
      retryable: false,
      cause: err,
    });
  }
}
