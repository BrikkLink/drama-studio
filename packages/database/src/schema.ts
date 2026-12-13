// DRAMA STUDIO AI — schéma Phase 1 (fondation).
// Les tables des phases suivantes arrivent par migrations successives.
import {
  bigint, boolean, char, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow().$onUpdate(() => new Date());

export const mediaKind = pgEnum("media_kind", ["image", "video", "audio"]);
export const validationStatus = pgEnum("validation_status", ["draft", "pending", "validated", "rejected"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Sessions serveur : seul le hash SHA-256 du jeton est stocké. */
export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: char("token_hash", { length: 64 }).notNull().unique(),
  expiresAt: ts("expires_at").notNull(),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
}, (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)]);

export const userSettings = pgTable("user_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  /** Budget max par opération, en centimes d'euro. null = non défini. */
  maxBudgetCents: integer("max_budget_cents"),
  preferences: jsonb("preferences").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  description: text("description"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("projects_owner_idx").on(t.ownerId, t.archivedAt)]);

/** Ressource logique. Les fichiers sont dans asset_versions (immuables). */
export const assets = pgTable("assets", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  description: text("description"),
  kind: mediaKind("kind").notNull(),
  category: text("category"),
  sourceProvider: text("source_provider"),
  generationParams: jsonb("generation_params"),
  license: text("license"),
  validationStatus: validationStatus("validation_status").notNull().default("draft"),
  isFavorite: boolean("is_favorite").notNull().default(false),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("assets_owner_idx").on(t.ownerId, t.archivedAt, t.createdAt),
  index("assets_project_idx").on(t.projectId),
]);

/** Version immuable d'un fichier, adressé par son SHA-256. Jamais modifiée ni supprimée. */
export const assetVersions = pgTable("asset_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  assetId: uuid("asset_id").notNull().references(() => assets.id, { onDelete: "restrict" }),
  version: integer("version").notNull(),
  sha256: char("sha256", { length: 64 }).notNull(),
  storageKey: text("storage_key").notNull(),
  originalName: text("original_name").notNull(),
  mimeType: text("mime_type").notNull(),
  format: text("format").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  width: integer("width"),
  height: integer("height"),
  durationMs: integer("duration_ms"),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("asset_versions_asset_version_uq").on(t.assetId, t.version),
  index("asset_versions_sha_idx").on(t.sha256),
]);

export const activityLogs = pgTable("activity_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  entityType: text("entity_type"),
  entityId: uuid("entity_id"),
  meta: jsonb("meta").notNull().default({}),
  ip: text("ip"),
  createdAt: createdAt(),
}, (t) => [index("activity_user_idx").on(t.userId, t.createdAt)]);

/** Passkeys (empreinte digitale / verrouillage écran) — WebAuthn. */
export const passkeys = pgTable("passkeys", {
  /** Identifiant de l'identifiant WebAuthn (base64url). */
  id: text("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** Clé publique COSE, encodée en base64url. */
  publicKey: text("public_key").notNull(),
  counter: bigint("counter", { mode: "number" }).notNull().default(0),
  transports: jsonb("transports").$type<string[]>().notNull().default([]),
  deviceType: text("device_type").notNull(),
  backedUp: boolean("backed_up").notNull().default(false),
  name: text("name").notNull(),
  createdAt: createdAt(),
  lastUsedAt: ts("last_used_at"),
}, (t) => [index("passkeys_user_idx").on(t.userId)]);

/** Défis WebAuthn à usage unique (durée de vie 5 min). */
export const authChallenges = pgTable("auth_challenges", {
  id: uuid("id").primaryKey().defaultRandom(),
  challenge: text("challenge").notNull(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  purpose: text("purpose").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: createdAt(),
}, (t) => [index("auth_challenges_expires_idx").on(t.expiresAt)]);
