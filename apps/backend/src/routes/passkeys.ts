/**
 * Passkeys (WebAuthn) : connexion par empreinte digitale / verrouillage d'écran.
 * Le téléphone garde la clé privée ; le serveur ne stocke que la clé publique.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, authChallenges, eq, lt, passkeys, users } from "@drama/database";
import { passkeyNameSchema, type PasskeyInfo } from "@drama/shared";
import type { AppContext } from "../app.js";
import { createSession, currentUser, requireUser, setSessionCookie } from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, badRequest, notFound } from "../lib/errors.js";

const CHALLENGE_COOKIE = "ds_challenge";
const CHALLENGE_TTL_MS = 5 * 60_000;

// La réponse WebAuthn est validée en profondeur par la bibliothèque ; ici on vérifie la forme.
const webauthnResponse = z.object({ id: z.string().min(1).max(1024), rawId: z.string(), type: z.literal("public-key"), response: z.record(z.string(), z.unknown()) }).passthrough();

const b64url = {
  encode: (b: Uint8Array) => Buffer.from(b).toString("base64url"),
  decode: (s: string) => new Uint8Array(Buffer.from(s, "base64url")),
};

export async function passkeyRoutes(app: FastifyInstance, { db, config }: AppContext) {
  const strict = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };
  const expectedOrigin = new URL(config.WEB_ORIGIN).origin;

  async function saveChallenge(reply: FastifyReply, challenge: string, purpose: string, userId: string | null) {
    // Ménage des défis expirés.
    await db.delete(authChallenges).where(lt(authChallenges.expiresAt, new Date()));
    const [c] = await db.insert(authChallenges)
      .values({ challenge, purpose, userId, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) })
      .returning({ id: authChallenges.id });
    reply.setCookie(CHALLENGE_COOKIE, c!.id, {
      httpOnly: true, sameSite: "strict", secure: config.isProd, path: "/api/auth/passkeys", maxAge: CHALLENGE_TTL_MS / 1000,
    });
  }

  /** Récupère ET consomme le défi (usage unique). */
  async function takeChallenge(req: FastifyRequest, reply: FastifyReply, purpose: string) {
    const id = req.cookies[CHALLENGE_COOKIE];
    reply.clearCookie(CHALLENGE_COOKIE, { path: "/api/auth/passkeys" });
    if (!id || !z.string().uuid().safeParse(id).success) throw badRequest("no_challenge", "Demande expirée, recommence");
    const [c] = await db.delete(authChallenges)
      .where(and(eq(authChallenges.id, id), eq(authChallenges.purpose, purpose)))
      .returning();
    if (!c || c.expiresAt.getTime() < Date.now()) throw badRequest("no_challenge", "Demande expirée, recommence");
    return c;
  }

  // ---------- Gestion (connecté) ----------

  app.get("/api/auth/passkeys", { preHandler: requireUser }, async (req): Promise<{ items: PasskeyInfo[] }> => {
    const user = currentUser(req);
    const rows = await db.select().from(passkeys).where(eq(passkeys.userId, user.id));
    return {
      items: rows.map((p) => ({
        id: p.id, name: p.name, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
      })),
    };
  });

  app.post("/api/auth/passkeys/register/options", { preHandler: requireUser, ...strict }, async (req, reply) => {
    const user = currentUser(req);
    const existing = await db.select({ id: passkeys.id, transports: passkeys.transports })
      .from(passkeys).where(eq(passkeys.userId, user.id));
    const options = await generateRegistrationOptions({
      rpName: "Drama Studio AI",
      rpID: config.RP_ID,
      userName: user.email,
      userDisplayName: user.displayName,
      userID: new TextEncoder().encode(user.id),
      attestationType: "none",
      excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    await saveChallenge(reply, options.challenge, "register", user.id);
    return options;
  });

  app.post("/api/auth/passkeys/register/verify", { preHandler: requireUser, ...strict }, async (req, reply) => {
    const user = currentUser(req);
    const body = z.object({ response: webauthnResponse, name: passkeyNameSchema.optional() }).parse(req.body);
    const challenge = await takeChallenge(req, reply, "register");
    if (challenge.userId !== user.id) throw badRequest("no_challenge", "Demande expirée, recommence");

    const result = await verifyRegistrationResponse({
      response: body.response as unknown as RegistrationResponseJSON,
      expectedChallenge: challenge.challenge,
      expectedOrigin,
      expectedRPID: config.RP_ID,
      requireUserVerification: true,
    }).catch(() => null);
    if (!result?.verified) throw new HttpError(400, "passkey_invalid", "Empreinte non reconnue, réessaie");

    const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
    await db.insert(passkeys).values({
      id: credential.id,
      userId: user.id,
      publicKey: b64url.encode(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
      name: body.name ?? "Mon téléphone",
    }).onConflictDoNothing();
    await logActivity(db, req, "auth.passkey_added", { meta: { name: body.name ?? "Mon téléphone" } });
    return reply.code(201).send({ ok: true });
  });

  app.post("/api/auth/passkeys/:id/remove", { preHandler: requireUser }, async (req) => {
    const user = currentUser(req);
    const { id } = z.object({ id: z.string().min(1).max(1024) }).parse(req.params);
    const [p] = await db.delete(passkeys).where(and(eq(passkeys.id, id), eq(passkeys.userId, user.id))).returning({ id: passkeys.id });
    if (!p) throw notFound("Empreinte introuvable");
    await logActivity(db, req, "auth.passkey_removed");
    return { ok: true };
  });

  // ---------- Connexion (sans mot de passe) ----------

  app.post("/api/auth/passkeys/login/options", strict, async (_req, reply) => {
    // Pas de liste d'identifiants : le téléphone propose directement la passkey du site.
    const options = await generateAuthenticationOptions({ rpID: config.RP_ID, userVerification: "required" });
    await saveChallenge(reply, options.challenge, "login", null);
    return options;
  });

  app.post("/api/auth/passkeys/login/verify", strict, async (req, reply) => {
    const body = z.object({ response: webauthnResponse }).parse(req.body);
    const challenge = await takeChallenge(req, reply, "login");
    const response = body.response as unknown as AuthenticationResponseJSON;

    const [pk] = await db.select().from(passkeys).where(eq(passkeys.id, response.id)).limit(1);
    if (!pk) throw new HttpError(401, "passkey_unknown", "Cette empreinte n'est pas enregistrée sur ce studio");

    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin,
      expectedRPID: config.RP_ID,
      credential: { id: pk.id, publicKey: b64url.decode(pk.publicKey), counter: pk.counter, transports: pk.transports },
      requireUserVerification: true,
    }).catch(() => null);
    if (!result?.verified) {
      await logActivity(db, req, "auth.login_failed", { userId: pk.userId, meta: { method: "passkey" } });
      throw new HttpError(401, "passkey_invalid", "Empreinte non reconnue");
    }

    await db.update(passkeys)
      .set({ counter: result.authenticationInfo.newCounter, lastUsedAt: new Date() })
      .where(eq(passkeys.id, pk.id));
    const [u] = await db.select({ id: users.id, email: users.email, displayName: users.displayName })
      .from(users).where(eq(users.id, pk.userId)).limit(1);
    if (!u) throw new HttpError(401, "passkey_unknown", "Compte introuvable");

    const { token, expiresAt } = await createSession(db, u.id, req.headers["user-agent"]);
    setSessionCookie(reply, token, expiresAt, config.isProd);
    await logActivity(db, req, "auth.login", { userId: u.id, meta: { method: "passkey" } });
    return { user: u };
  });
}
