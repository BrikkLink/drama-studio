// Applique les migrations SQL versionnées (dossier ./migrations).
import { fileURLToPath } from "node:url";
import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./index.js";

export const MIGRATIONS_FOLDER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");

/** `folder` sert uniquement aux tests de mise à niveau (copie partielle des migrations). */
export async function runMigrations(connectionString: string, folder: string = MIGRATIONS_FOLDER): Promise<void> {
  const { db, pool } = createDatabase(connectionString);
  try {
    await migrate(db, { migrationsFolder: folder });
  } finally {
    await pool.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL manquant");
  await runMigrations(url);
  console.log("Migrations appliquées.");
}
