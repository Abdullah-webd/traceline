import { and, eq, gt, lt, sql } from "drizzle-orm";
import { decodeJwt } from "jose";
import { db, schema } from "../db/client.ts";
import { decrypt, encrypt } from "../lib/crypto.ts";

export const SYSTEM = "system";
/** Don't hand out a token about to lapse mid-investigation. */
const MARGIN_MS = 60_000;

export class TokenUnavailableError extends Error {
  constructor(subject: string) {
    super(
      subject === SYSTEM
        ? "No valid app token for this installation yet. Forge delivers one hourly."
        : "Your Atlassian session for this investigation has expired. Ask Traceline again to continue.",
    );
  }
}

function expiry(token: string): Date {
  try {
    const exp = decodeJwt(token).exp;
    if (exp) return new Date(exp * 1000);
  } catch {
    // Opaque token: fall through to the documented minimum lifetime.
  }
  return new Date(Date.now() + 110 * 60_000);
}

/** When a token was issued and when it lapses, for logs: never the token itself. */
export function tokenTimes(token: string): { issuedAt: string | null; expiresAt: string | null } {
  try {
    const { iat, exp } = decodeJwt(token);
    const at = (s?: number) => (s ? new Date(s * 1000).toISOString() : null);
    return { issuedAt: at(iat), expiresAt: at(exp) };
  } catch {
    return { issuedAt: null, expiresAt: null };
  }
}

export async function saveToken(installationId: string, subject: string, token: string | undefined): Promise<void> {
  if (!token) return;
  const row = { installationId, subject, sealed: encrypt(token), expiresAt: expiry(token) };
  await db()
    .insert(schema.authToken)
    .values(row)
    .onConflictDoUpdate({
      target: [schema.authToken.installationId, schema.authToken.subject],
      set: { sealed: row.sealed, expiresAt: row.expiresAt },
      setWhere: lt(schema.authToken.expiresAt, sql`excluded.expires_at`),
    });
}

export async function getToken(installationId: string, subject: string): Promise<string> {
  const [row] = await db()
    .select()
    .from(schema.authToken)
    .where(
      and(
        eq(schema.authToken.installationId, installationId),
        eq(schema.authToken.subject, subject),
        gt(schema.authToken.expiresAt, new Date(Date.now() + MARGIN_MS)),
      ),
    );
  if (!row) throw new TokenUnavailableError(subject);
  return decrypt(row.sealed);
}

export async function purgeExpiredTokens(): Promise<void> {
  await db().delete(schema.authToken).where(lt(schema.authToken.expiresAt, new Date()));
}
