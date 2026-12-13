// DRAMA STUDIO AI — schéma Phase 1 (fondation).
// Les tables des phases suivantes arrivent par migrations successives.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, bigint, boolean, char, check, index, integer, jsonb, pgEnum, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid,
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

// =============================================================================
//  PHASE 2a — CHARACTER VAULT
// =============================================================================

export const referenceKind = pgEnum("reference_kind", [
  "portrait", "front", "profile", "back", "full_body", "pose", "proportions", "outfit", "expression", "other",
]);
export const referenceStatus = pgEnum("reference_status", ["draft", "validated", "rejected"]);
export const outfitCategory = pgEnum("outfit_category", ["main", "alternative", "seasonal"]);

export const characters = pgTable("characters", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  // Identité
  name: text("name").notNull(),
  nickname: text("nickname"),
  description: text("description"),
  fictionalAge: text("fictional_age"),
  personality: text("personality"),
  temperament: text("temperament"),
  speechStyle: text("speech_style"),
  accent: text("accent"),
  language: text("language"),
  visualTraits: text("visual_traits"),
  // Cohérence visuelle
  identityPrompt: text("identity_prompt"),
  neverChange: jsonb("never_change").$type<string[]>().notNull().default([]),
  allowedVariations: jsonb("allowed_variations").$type<string[]>().notNull().default([]),
  revision: integer("revision").notNull().default(1),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("characters_owner_idx").on(t.ownerId, t.archivedAt)]);

/** Instantané complet de la fiche à chaque révision (historique des versions). */
export const characterRevisions = pgTable("character_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  characterId: uuid("character_id").notNull().references(() => characters.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("character_revisions_uq").on(t.characterId, t.revision)]);

/** Un personnage peut apparaître dans plusieurs projets. */
export const characterProjects = pgTable("character_projects", {
  characterId: uuid("character_id").notNull().references(() => characters.id, { onDelete: "restrict" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.characterId, t.projectId] }), index("character_projects_project_idx").on(t.projectId)]);

export const characterOutfits = pgTable("character_outfits", {
  id: uuid("id").primaryKey().defaultRandom(),
  characterId: uuid("character_id").notNull().references(() => characters.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  category: outfitCategory("category").notNull().default("main"),
  description: text("description"),
  shoes: text("shoes"),
  accessories: text("accessories"),
  season: text("season"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("character_outfits_char_idx").on(t.characterId)]);

export const characterExpressions = pgTable("character_expressions", {
  id: uuid("id").primaryKey().defaultRandom(),
  characterId: uuid("character_id").notNull().references(() => characters.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  description: text("description"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("character_expressions_char_idx").on(t.characterId)]);

/**
 * Emplacement d'une image de référence (portrait, face, profil, tenue, expression…).
 * Le contenu est dans character_reference_versions ; current_version_id = version utilisée.
 */
export const characterReferences = pgTable("character_references", {
  id: uuid("id").primaryKey().defaultRandom(),
  characterId: uuid("character_id").notNull().references(() => characters.id, { onDelete: "restrict" }),
  kind: referenceKind("kind").notNull(),
  label: text("label"),
  outfitId: uuid("outfit_id").references(() => characterOutfits.id, { onDelete: "restrict" }),
  expressionId: uuid("expression_id").references(() => characterExpressions.id, { onDelete: "restrict" }),
  isPriority: boolean("is_priority").notNull().default(false),
  currentVersionId: uuid("current_version_id").references((): AnyPgColumn => characterReferenceVersions.id, { onDelete: "restrict" }),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("character_references_char_idx").on(t.characterId),
  check("character_references_one_parent", sql`num_nonnulls(${t.outfitId}, ${t.expressionId}) <= 1`),
  check("character_references_outfit_kind", sql`(${t.outfitId} is null) = (${t.kind} <> 'outfit')`),
  check("character_references_expression_kind", sql`(${t.expressionId} is null) = (${t.kind} <> 'expression')`),
]);

/** Version immuable d'une référence : pointe vers un fichier de l'Asset Vault (aucune copie). */
export const characterReferenceVersions = pgTable("character_reference_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  referenceId: uuid("reference_id").notNull().references(() => characterReferences.id, { onDelete: "restrict" }),
  version: integer("version").notNull(),
  assetVersionId: uuid("asset_version_id").notNull().references(() => assetVersions.id, { onDelete: "restrict" }),
  status: referenceStatus("status").notNull().default("draft"),
  note: text("note"),
  validatedAt: ts("validated_at"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("character_reference_versions_uq").on(t.referenceId, t.version),
  index("character_reference_versions_asset_idx").on(t.assetVersionId),
]);

export const characterVoices = pgTable("character_voices", {
  id: uuid("id").primaryKey().defaultRandom(),
  characterId: uuid("character_id").notNull().references(() => characters.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  provider: text("provider"),
  providerVoiceId: text("provider_voice_id"),
  speed: real("speed"),
  tone: text("tone"),
  pronunciation: text("pronunciation"),
  settings: jsonb("settings").notNull().default({}),
  sampleAssetVersionId: uuid("sample_asset_version_id").references(() => assetVersions.id, { onDelete: "restrict" }),
  isPrimary: boolean("is_primary").notNull().default(false),
  isCloned: boolean("is_cloned").notNull().default(false),
  /** Obligatoire pour une voix clonée : l'autorisation de la personne a été obtenue. */
  consentConfirmed: boolean("consent_confirmed").notNull().default(false),
  consentNote: text("consent_note"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("character_voices_char_idx").on(t.characterId),
  uniqueIndex("character_voices_one_primary").on(t.characterId).where(sql`${t.isPrimary} and ${t.archivedAt} is null`),
  check("character_voices_clone_consent", sql`not ${t.isCloned} or ${t.consentConfirmed}`),
]);

// ---------- Structure minimale des épisodes (pour réutiliser les personnages) ----------

export const seasons = pgTable("seasons", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  number: integer("number").notNull(),
  title: text("title"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("seasons_project_number_uq").on(t.projectId, t.number)]);

export const episodes = pgTable("episodes", {
  id: uuid("id").primaryKey().defaultRandom(),
  seasonId: uuid("season_id").notNull().references(() => seasons.id, { onDelete: "restrict" }),
  number: integer("number").notNull(),
  title: text("title").notNull(),
  synopsis: text("synopsis"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("episodes_season_number_uq").on(t.seasonId, t.number)]);

export const episodeCharacters = pgTable("episode_characters", {
  episodeId: uuid("episode_id").notNull().references(() => episodes.id, { onDelete: "restrict" }),
  characterId: uuid("character_id").notNull().references(() => characters.id, { onDelete: "restrict" }),
  role: text("role"),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.episodeId, t.characterId] }), index("episode_characters_char_idx").on(t.characterId)]);
