import type { FastifyInstance } from "fastify";
import { count, eq, userSettings, users } from "@drama/database";
import { loginSchema, registerSchema } from "@drama/shared";
import type { AppContext } from "../app.js";
import {
  SESSION_COOKIE, createSession, currentUser, destroySession, hashPassword,
  requireUser, safeEqual, setSessionCookie, verifyDummy, verifyPassword,
} from "../lib/auth.js";
import { logActivity } from "../lib/activity.js";
import { HttpError, forbidden } from "../lib/errors.js";

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config } = ctx;
  const strict = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

  /** Indique au front si l'inscription est ouverte (1er compte, ou ALLOW_REGISTRATION). */
  app.get("/api/auth/status", async () => {
    const [row] = await db.select({ n: count() }).from(users);
    const hasUsers = (row?.n ?? 0) > 0;
    return {
      registrationOpen: !hasUsers || config.ALLOW_REGISTRATION,
      hasUsers,
      setupCodeRequired: !hasUsers && Boolean(config.SETUP_CODE),
    };
  });

  app.post("/api/auth/register", strict, async (req, reply) => {
    const input = registerSchema.parse(req.body);
    const [row] = await db.select({ n: count() }).from(users);
    const firstAccount = (row?.n ?? 0) === 0;
    if (!firstAccount && !config.ALLOW_REGISTRATION) throw forbidden("Inscriptions fermées");
    // Installation fraîche : le 1er compte exige le code d'installation choisi par le propriétaire.
    if (firstAccount && config.SETUP_CODE && !safeEqual(input.setupCode ?? "", config.SETUP_CODE)) {
      await logActivity(db, req, "auth.setup_code_rejected", { userId: null });
      throw forbidden("Code d'installation incorrect");
    }

    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email)).limit(1);
    if (existing.length) throw new HttpError(409, "email_taken", "Cet email est déjà utilisé");

    const passwordHash = await hashPassword(input.password);
    const user = await db.transaction(async (tx) => {
      const [u] = await tx.insert(users)
        .values({ email: input.email, displayName: input.displayName, passwordHash })
        .returning({ id: users.id, email: users.email, displayName: users.displayName });
      await tx.insert(userSettings).values({ userId: u!.id });
      return u!;
    });

    const { token, expiresAt } = await createSession(db, user.id, req.headers["user-agent"]);
    setSessionCookie(reply, token, expiresAt, config.isProd);
    await logActivity(db, req, "auth.register", { userId: user.id, entityType: "user", entityId: user.id });
    return reply.code(201).send({ user });
  });

  app.post("/api/auth/login", strict, async (req, reply) => {
    const input = loginSchema.parse(req.body);
    const [u] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
    const ok = u ? await verifyPassword(u.passwordHash, input.password).catch(() => false) : (await verifyDummy(input.password), false);
    if (!u || !ok) {
      await logActivity(db, req, "auth.login_failed", { userId: u?.id ?? null });
      throw new HttpError(401, "invalid_credentials", "Email ou mot de passe incorrect");
    }
    const { token, expiresAt } = await createSession(db, u.id, req.headers["user-agent"]);
    setSessionCookie(reply, token, expiresAt, config.isProd);
    await logActivity(db, req, "auth.login", { userId: u.id });
    return { user: { id: u.id, email: u.email, displayName: u.displayName } };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const userId = req.user?.id;
    await destroySession(db, req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    if (userId) await logActivity(db, req, "auth.logout", { userId });
    return { ok: true };
  });

  app.get("/api/auth/me", { preHandler: requireUser }, async (req) => ({ user: currentUser(req) }));
}
