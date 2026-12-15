import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import { ZodError } from "zod";
import { sql, type Database } from "@drama/database";
import type { LipSyncProvider } from "@drama/providers";
import type { AppConfig } from "./config.js";
import { SESSION_COOKIE, resolveSession, setSessionCookie } from "./lib/auth.js";
import { HttpError, loggableError } from "./lib/errors.js";
import type { LocalStorage } from "./lib/storage.js";
import type { AssetImporter } from "./lib/asset-import.js";
import { assetRoutes } from "./routes/assets.js";
import { characterRoutes } from "./routes/characters.js";
import { voiceRoutes } from "./routes/voices.js";
import { environmentRoutes } from "./routes/environments.js";
import { episodeRoutes } from "./routes/episodes.js";
import { sceneRoutes } from "./routes/scenes.js";
import { authRoutes } from "./routes/auth.js";
import { passkeyRoutes } from "./routes/passkeys.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { projectRoutes } from "./routes/projects.js";
import { providerRoutes } from "./routes/providers.js";
import { promptRoutes } from "./routes/prompts.js";
import { generationRoutes } from "./routes/generations.js";
import { artDirectionRoutes } from "./routes/art-directions.js";
import { shotRoutes } from "./routes/shots.js";
import { performanceRoutes } from "./routes/performance.js";
import { mediaRoutes } from "./routes/media.js";
import { productionRoutes } from "./routes/productions.js";
import { coherenceRoutes } from "./routes/coherence.js";
import { finalCutRoutes } from "./routes/finalcut.js";
import type { GenerationEngine } from "./lib/engine.js";
import { createEngine, createRuntime } from "./lib/runtime.js";
import { syncCatalog, type ProvidersContext } from "./lib/providers.js";

export interface AppContext { db: Database; storage: LocalStorage; importer: AssetImporter; config: AppConfig; providers: ProvidersContext; lipsync: Map<string, LipSyncProvider> }

declare module "fastify" {
  interface FastifyInstance {
    /** Contexte partagé (tests : piloter le moteur de génération avec le même registre et le même trousseau). */
    dramaContext: AppContext;
    /** Moteur de génération démarré avec le serveur (null si GENERATION_WORKER=false). */
    generationEngine: GenerationEngine | null;
    /** Liste des routes enregistrées (sert au test de couverture des contrôles d'accès). */
    routeList: Array<{ method: string; url: string }>;
  }
}

/** Garde-fous de la base (déclencheurs) traduits en refus 409 lisibles. */
const GUARD_MESSAGES: Record<string, string> = {
  shots_locked_frozen: "Plan verrouillé : déverrouille-le d'abord",
  shots_lock_validated: "Un plan se verrouille sur une bible validée",
  art_direction_versions_frozen: "Version de bible figée : crée une nouvelle version",
  art_directions_current_validated: "La bible en service doit être une version validée",
  art_direction_references_frozen: "Version de bible figée : ses références ne changent plus",
  dialogue_lines_voice_validated: "La voix d'une réplique doit être une version validée du personnage",
  dialogue_lines_beat_kind: "Retire d'abord la réplique de ce temps de jeu",
  character_voice_versions_frozen: "Version de voix figée",
  character_voices_current_validated: "La voix en service doit être une version validée",
  character_voices_locked: "Voix validée : ses réglages ne se modifient plus",
  lipsync_tracks_frozen: "Piste labiale figée : calcule une nouvelle version",
  shot_performances_frozen: "Performance verrouillée : crée une nouvelle version",
  lipsync_jobs_transition: "Changement d'état de la tâche refusé",
  media_jobs_transition: "Changement d'état de la tâche refusé",
  media_jobs_frozen: "Tâche terminée : elle ne se modifie plus",
  productions_frozen: "Production figée",
  productions_transition: "Changement d'état de la production refusé",
  production_tasks_frozen: "Structure du plan de production figée",
  production_results_frozen: "Résultat figé : il ne se modifie plus",
  timelines_frozen: "Une timeline ne se supprime pas : archive-la",
};
const GUARD_CONSTRAINTS = new Set(Object.keys(GUARD_MESSAGES));

/** Chemins masqués dans tous les journaux : secrets, mots de passe, cookies, clés API. */
export const REDACT_PATHS = [
  "req.headers.cookie", "req.headers.authorization", "req.headers['x-api-key']",
  "res.headers['set-cookie']", "*.password", "*.passwordHash", "*.apiKey", "*.token", "*.secret",
  "*.ciphertext", "*.authTag", "*.iv", "req.body",
];

/** « /a?x=1&key=SECRET » → « /a?x=…&key=… » : on garde les noms, jamais les valeurs. */
export function maskQuery(url: string): string {
  const i = url.indexOf("?");
  if (i < 0) return url;
  const names = url.slice(i + 1).split("&").filter(Boolean).map((p) => `${decodeURIComponent(p.split("=")[0] ?? "").slice(0, 40)}=…`);
  return `${url.slice(0, i)}?${names.join("&")}`;
}

export async function buildApp(config: AppConfig, db: Database, opts: { logger?: boolean; logStream?: NodeJS.WritableStream } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === false ? false : {
      level: config.isProd ? "info" : "debug",
      redact: { paths: REDACT_PATHS, censor: "[masqué]" },
      // Adresse journalisée sans les VALEURS des paramètres d'URL (un secret mis par erreur dans « ?key=… » ne fuit pas).
      serializers: {
        req: (req: { method: string; url: string; hostname?: string; ip?: string; socket?: { remotePort?: number } }) => ({
          method: req.method, url: maskQuery(req.url), host: req.hostname, remoteAddress: req.ip, remotePort: req.socket?.remotePort,
        }),
      },
      ...(opts.logStream ? { stream: opts.logStream } : {}),
    },
    trustProxy: config.isProd,
    bodyLimit: 1024 * 1024,
  });

  const rt = await createRuntime(config);
  const { storage, importer, providers } = rt;
  await syncCatalog(db, providers.registry);
  const ctx: AppContext = { db, storage, importer, config, providers, lipsync: rt.lipsync };

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cookie);
  await app.register(rateLimit, { global: true, max: config.RATE_LIMIT_PER_MIN, timeWindow: "1 minute" });
  const maxFile = Math.max(config.MAX_IMAGE_MB, config.MAX_AUDIO_MB, config.MAX_VIDEO_MB) * 1024 * 1024;
  await app.register(multipart, { limits: { files: 1, fields: 10, fileSize: maxFile, fieldSize: 10_000 } });

  app.decorateRequest("user", null);
  const routeList: Array<{ method: string; url: string }> = [];
  app.decorate("routeList", routeList);
  app.addHook("onRoute", (r) => {
    for (const m of [r.method].flat()) if (m !== "HEAD") routeList.push({ method: m, url: r.url });
  });

  // Protection CSRF : toute requête qui modifie quelque chose doit venir du front autorisé.
  const allowedOrigin = new URL(config.WEB_ORIGIN).origin;
  app.addHook("onRequest", async (req) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    const origin = req.headers.origin;
    if (origin && origin !== allowedOrigin) throw new HttpError(403, "bad_origin", "Origine non autorisée");
  });

  app.addHook("preHandler", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    const session = await resolveSession(db, token);
    req.user = session?.user ?? null;
    // Session prolongée : on renvoie le cookie avec la nouvelle date d'expiration.
    if (session?.renewedUntil && token) setSessionCookie(reply, token, session.renewedUntil, config.isProd);
  });

  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: "validation", message: "Données invalides",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    }
    if (err instanceof HttpError) {
      // Détails structurés autorisés (jamais de secret) : variables manquantes, budgets dépassés.
      const extra = err as HttpError & { missing?: unknown; budgets?: unknown };
      return reply.code(err.statusCode).send({ error: err.code, message: err.message,
        ...(extra.missing ? { missing: extra.missing } : {}), ...(extra.budgets ? { budgets: extra.budgets } : {}) });
    }
    // Phase 4.7 : un garde-fou de la base (version figée, plan verrouillé…) devient un refus clair, jamais une erreur 500.
    const pgErr = ((err as { cause?: unknown }).cause ?? err) as { code?: string; constraint?: string };
    if (pgErr.code === "23514" && pgErr.constraint && GUARD_CONSTRAINTS.has(pgErr.constraint)) {
      return reply.code(409).send({ error: pgErr.constraint, message: GUARD_MESSAGES[pgErr.constraint] ?? "Opération refusée : élément protégé" });
    }
    const status = (err as FastifyError).statusCode ?? 500;
    if (status === 413 || (err as FastifyError).code === "FST_REQ_FILE_TOO_LARGE") {
      return reply.code(413).send({ error: "too_large", message: "Fichier trop volumineux" });
    }
    if (status < 500) return reply.code(status).send({ error: "request", message: err.message });
    req.log.error({ error: loggableError(err) }, "Erreur serveur");
    return reply.code(500).send({ error: "internal", message: "Erreur interne" });
  });

  app.get("/api/health", async () => {
    await db.execute(sql`select 1`);
    return { status: "ok", db: "ok" };
  });

  await app.register(async (s) => authRoutes(s, ctx));
  await app.register(async (s) => passkeyRoutes(s, ctx));
  await app.register(async (s) => projectRoutes(s, ctx));
  await app.register(async (s) => assetRoutes(s, ctx));
  await app.register(async (s) => dashboardRoutes(s, ctx));
  await app.register(async (s) => characterRoutes(s, ctx));
  await app.register(async (s) => voiceRoutes(s, ctx));
  await app.register(async (s) => episodeRoutes(s, ctx));
  await app.register(async (s) => environmentRoutes(s, ctx));
  await app.register(async (s) => sceneRoutes(s, ctx));
  await app.register(async (s) => providerRoutes(s, ctx));
  await app.register(async (s) => promptRoutes(s, ctx));
  await app.register(async (s) => generationRoutes(s, ctx));
  await app.register(async (s) => artDirectionRoutes(s, ctx));
  await app.register(async (s) => shotRoutes(s, ctx));
  await app.register(async (s) => performanceRoutes(s, ctx));
  await app.register(async (s) => mediaRoutes(s, ctx));
  await app.register(async (s) => productionRoutes(s, ctx));
  await app.register(async (s) => coherenceRoutes(s, ctx));
  await app.register(async (s) => finalCutRoutes(s, ctx));

  // Moteur de génération : démarré avec le serveur, arrêté proprement (étape en cours terminée) à la fermeture.
  app.decorate("dramaContext", ctx);
  let engine: GenerationEngine | null = null;
  if (config.GENERATION_WORKER) {
    engine = createEngine(config, db, rt, { log: app.log });
    app.addHook("onReady", async () => { engine!.start(); app.log.info({ worker: engine!.workerId }, "Moteur de génération démarré"); });
    app.addHook("onClose", async () => { await engine!.stop(); });
  }
  app.decorate("generationEngine", engine);

  return app;
}
