import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import type { FastifyReply, FastifyRequest } from "fastify";
import { eq, sessions, sql, users, type Database } from "@drama/database";
import type { PublicUser } from "@drama/shared";
import { unauthorized } from "./errors.js";

export const SESSION_COOKIE = "ds_session";
const DAY = 86_400_000;
/** Session longue : 1 an, prolongée automatiquement à l'usage. */
export const SESSION_DAYS = 365;
/** On prolonge quand il reste moins de 335 jours (≈ une fois par mois d'utilisation). */
const RENEW_BELOW_DAYS = 335;

// Paramètres argon2id (recommandations OWASP : m=19 MiB, t=2, p=1).
const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 };

export const hashPassword = (pw: string) => hash(pw, ARGON);
export const verifyPassword = (stored: string, pw: string) => verify(stored, pw);

// Hash factice pour que la durée de réponse soit identique si l'email n'existe pas.
let dummyHash: string | undefined;
export async function verifyDummy(pw: string) {
  dummyHash ??= await hashPassword("dummy-password-for-timing");
  await verify(dummyHash, pw).catch(() => false);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Comparaison à temps constant de deux chaînes. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export async function createSession(db: Database, userId: string, userAgent?: string) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * DAY);
  await db.insert(sessions).values({
    userId, tokenHash: sha256(token), expiresAt, userAgent: userAgent?.slice(0, 300),
  });
  return { token, expiresAt };
}

export interface ResolvedSession { user: PublicUser; renewedUntil: Date | null }

export async function resolveSession(db: Database, token: string | undefined): Promise<ResolvedSession | null> {
  if (!token || token.length > 100) return null;
  const rows = await db
    .select({ sid: sessions.id, expiresAt: sessions.expiresAt, id: users.id, email: users.email, displayName: users.displayName })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, sha256(token)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const now = Date.now();
  if (row.expiresAt.getTime() < now) {
    await db.delete(sessions).where(eq(sessions.id, row.sid));
    return null;
  }
  let renewedUntil: Date | null = null;
  if (row.expiresAt.getTime() - now < RENEW_BELOW_DAYS * DAY) {
    renewedUntil = new Date(now + SESSION_DAYS * DAY);
    await db.update(sessions).set({ lastSeenAt: sql`now()`, expiresAt: renewedUntil }).where(eq(sessions.id, row.sid));
  } else {
    await db.update(sessions).set({ lastSeenAt: sql`now()` }).where(eq(sessions.id, row.sid));
  }
  return { user: { id: row.id, email: row.email, displayName: row.displayName }, renewedUntil };
}

export async function destroySession(db: Database, token: string | undefined) {
  if (!token) return;
  await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
}

export function setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date, secure: boolean) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure, path: "/", expires: expiresAt,
  });
}

declare module "fastify" {
  interface FastifyRequest { user: PublicUser | null }
}

/** preHandler : bloque si pas de session valide. */
export async function requireUser(req: FastifyRequest): Promise<void> {
  if (!req.user) throw unauthorized();
}

export function currentUser(req: FastifyRequest): PublicUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
