/**
 * Travailleur de génération AUTONOME (sans serveur HTTP).
 * Même moteur, même registre, même circuit Asset Vault que dans l'API : le séparer revient à lancer
 * l'API avec GENERATION_WORKER=false et ce processus à côté (autant d'exemplaires que voulu : les baux
 * PostgreSQL empêchent deux travailleurs de traiter la même demande).
 */
import pino from "pino";
import { createDatabase } from "@drama/database";
import { REDACT_PATHS } from "./app.js";
import { loadConfig } from "./config.js";
import { createEngine, createRuntime } from "./lib/runtime.js";

const config = loadConfig();
const log = pino({ level: config.isProd ? "info" : "debug", redact: { paths: REDACT_PATHS, censor: "[masqué]" } });
const { db, pool } = createDatabase(config.DATABASE_URL);
const rt = await createRuntime(config);
const engine = createEngine(config, db, rt, { log });

let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  log.info({ signal, worker: engine.workerId }, "Arrêt du travailleur : étape en cours terminée, baux libérés");
  await engine.stop();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

engine.start();
log.info({ worker: engine.workerId, adapters: [...rt.providers.registry.keys()] }, "Travailleur de génération démarré");
