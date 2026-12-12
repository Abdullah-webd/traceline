import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../config.ts";

const derive = (purpose: string) => Buffer.from(hkdfSync("sha256", env().ENGINE_SECRET, "traceline", purpose, 32));

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derive("token-encryption"), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function decrypt(sealed: string): string {
  const raw = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", derive("token-encryption"), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

/** Signed, expiring confirmation bound to one action and one user. */
export function signConfirm(actionId: string, accountId: string, ttlMs = 10 * 60_000): string {
  const exp = Date.now() + ttlMs;
  const mac = createHmac("sha256", derive("action-confirm"))
    .update(`${actionId}|${accountId}|${exp}`)
    .digest("base64url");
  return `${exp}.${mac}`;
}

export function verifyConfirm(token: string, actionId: string, accountId: string): boolean {
  const [expRaw, mac] = token.split(".");
  const exp = Number(expRaw);
  if (!mac || !Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = createHmac("sha256", derive("action-confirm")).update(`${actionId}|${accountId}|${exp}`).digest();
  const given = Buffer.from(mac, "base64url");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
