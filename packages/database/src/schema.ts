// DRAMA STUDIO AI — schéma Phase 1 (fondation).
// Les tables des phases suivantes arrivent par migrations successives.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, type PgTableExtraConfigValue, bigint, boolean, char, check, customType, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid,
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
}, (t) => [index("character_outfits_char_idx").on(t.characterId), uniqueIndex("character_outfits_id_char_uq").on(t.id, t.characterId)]);

export const characterExpressions = pgTable("character_expressions", {
  id: uuid("id").primaryKey().defaultRandom(),
  characterId: uuid("character_id").notNull().references(() => characters.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  description: text("description"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("character_expressions_char_idx").on(t.characterId), uniqueIndex("character_expressions_id_char_uq").on(t.id, t.characterId)]);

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
}, (t): PgTableExtraConfigValue[] => [
  index("character_references_char_idx").on(t.characterId),
  foreignKey({ name: "character_references_outfit_same_char_fk", columns: [t.outfitId, t.characterId], foreignColumns: [characterOutfits.id, characterOutfits.characterId] }).onDelete("restrict"),
  foreignKey({ name: "character_references_expression_same_char_fk", columns: [t.expressionId, t.characterId], foreignColumns: [characterExpressions.id, characterExpressions.characterId] }).onDelete("restrict"),
  foreignKey({ name: "character_references_current_same_ref_fk", columns: [t.currentVersionId, t.id], foreignColumns: [characterReferenceVersions.id, characterReferenceVersions.referenceId] }).onDelete("restrict"),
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
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("character_reference_versions_uq").on(t.referenceId, t.version),
  uniqueIndex("character_reference_versions_id_ref_uq").on(t.id, t.referenceId),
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

// =============================================================================
//  PHASE 2c — WORLD BUILDER
//  Les éléments d'un décor (variantes, angles, objets) portent une clé (id, environment_id)
//  pour que PostgreSQL refuse tout rattachement au mauvais décor (clés étrangères composées).
// =============================================================================

export const environmentCategory = pgEnum("environment_category", [
  "neighborhood", "street", "restaurant", "shop", "apartment", "house", "office", "vehicle", "interior", "exterior", "other",
]);
export const timeOfDay = pgEnum("time_of_day", ["dawn", "day", "golden_hour", "dusk", "night", "any"]);
export const weather = pgEnum("weather", ["clear", "cloudy", "rain", "storm", "snow", "fog", "wind", "any"]);
export const shotType = pgEnum("shot_type", ["wide", "medium", "close", "high_angle", "low_angle", "pov", "aerial", "other"]);
export const propCategory = pgEnum("prop_category", ["furniture", "object", "decor", "vehicle", "signage", "other"]);
export const environmentReferenceKind = pgEnum("environment_reference_kind", [
  "establishing", "detail", "variant", "angle", "prop", "lighting", "mood", "other",
]);

export const environments = pgTable("environments", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  category: environmentCategory("category").notNull().default("other"),
  description: text("description"),
  location: text("location"),
  palette: jsonb("palette").$type<Array<{ hex: string; label?: string }>>().notNull().default([]),
  lighting: text("lighting"),
  mood: text("mood"),
  identityPrompt: text("identity_prompt"),
  neverChange: jsonb("never_change").$type<string[]>().notNull().default([]),
  allowedVariations: jsonb("allowed_variations").$type<string[]>().notNull().default([]),
  revision: integer("revision").notNull().default(1),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("environments_owner_idx").on(t.ownerId, t.archivedAt)]);

export const environmentRevisions = pgTable("environment_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  environmentId: uuid("environment_id").notNull().references(() => environments.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("environment_revisions_uq").on(t.environmentId, t.revision)]);

export const environmentVariants = pgTable("environment_variants", {
  id: uuid("id").primaryKey().defaultRandom(),
  environmentId: uuid("environment_id").notNull().references(() => environments.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  timeOfDay: timeOfDay("time_of_day").notNull().default("any"),
  weather: weather("weather").notNull().default("any"),
  season: text("season"),
  lighting: text("lighting"),
  mood: text("mood"),
  promptAddition: text("prompt_addition"),
  isDefault: boolean("is_default").notNull().default(false),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("environment_variants_id_env_uq").on(t.id, t.environmentId),
  uniqueIndex("environment_variants_one_default").on(t.environmentId).where(sql`${t.isDefault} and ${t.archivedAt} is null`),
]);

export const environmentCameraAngles = pgTable("environment_camera_angles", {
  id: uuid("id").primaryKey().defaultRandom(),
  environmentId: uuid("environment_id").notNull().references(() => environments.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  shotType: shotType("shot_type").notNull().default("other"),
  description: text("description"),
  cameraPosition: text("camera_position"),
  lens: text("lens"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("environment_angles_id_env_uq").on(t.id, t.environmentId)]);

export const environmentProps = pgTable("environment_props", {
  id: uuid("id").primaryKey().defaultRandom(),
  environmentId: uuid("environment_id").notNull().references(() => environments.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  category: propCategory("category").notNull().default("object"),
  description: text("description"),
  placement: text("placement"),
  /** Doit rester visible et à sa place d'un plan à l'autre (continuité). */
  isFixed: boolean("is_fixed").notNull().default(false),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("environment_props_id_env_uq").on(t.id, t.environmentId)]);

export const environmentReferences = pgTable("environment_references", {
  id: uuid("id").primaryKey().defaultRandom(),
  environmentId: uuid("environment_id").notNull().references(() => environments.id, { onDelete: "restrict" }),
  kind: environmentReferenceKind("kind").notNull(),
  label: text("label"),
  variantId: uuid("variant_id"),
  angleId: uuid("angle_id"),
  propId: uuid("prop_id"),
  isPriority: boolean("is_priority").notNull().default(false),
  currentVersionId: uuid("current_version_id"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  index("environment_references_env_idx").on(t.environmentId),
  uniqueIndex("environment_references_id_env_uq").on(t.id, t.environmentId),
  foreignKey({ name: "environment_references_variant_fk", columns: [t.variantId, t.environmentId], foreignColumns: [environmentVariants.id, environmentVariants.environmentId] }).onDelete("restrict"),
  foreignKey({ name: "environment_references_angle_fk", columns: [t.angleId, t.environmentId], foreignColumns: [environmentCameraAngles.id, environmentCameraAngles.environmentId] }).onDelete("restrict"),
  foreignKey({ name: "environment_references_prop_fk", columns: [t.propId, t.environmentId], foreignColumns: [environmentProps.id, environmentProps.environmentId] }).onDelete("restrict"),
  foreignKey({ name: "environment_references_current_fk", columns: [t.currentVersionId, t.id], foreignColumns: [environmentReferenceVersions.id, environmentReferenceVersions.referenceId] }).onDelete("restrict"),
  check("environment_references_variant_kind", sql`(${t.variantId} is null) = (${t.kind} <> 'variant')`),
  check("environment_references_angle_kind", sql`(${t.angleId} is null) = (${t.kind} <> 'angle')`),
  check("environment_references_prop_kind", sql`(${t.propId} is null) = (${t.kind} <> 'prop')`),
]);

export const environmentReferenceVersions = pgTable("environment_reference_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  referenceId: uuid("reference_id").notNull().references(() => environmentReferences.id, { onDelete: "restrict" }),
  version: integer("version").notNull(),
  assetVersionId: uuid("asset_version_id").notNull().references(() => assetVersions.id, { onDelete: "restrict" }),
  status: referenceStatus("status").notNull().default("draft"),
  note: text("note"),
  validatedAt: ts("validated_at"),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("environment_reference_versions_uq").on(t.referenceId, t.version),
  uniqueIndex("environment_reference_versions_id_ref_uq").on(t.id, t.referenceId),
  index("environment_reference_versions_asset_idx").on(t.assetVersionId),
]);

export const environmentProjects = pgTable("environment_projects", {
  environmentId: uuid("environment_id").notNull().references(() => environments.id, { onDelete: "restrict" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.environmentId, t.projectId] }), index("environment_projects_project_idx").on(t.projectId)]);

export const episodeEnvironments = pgTable("episode_environments", {
  episodeId: uuid("episode_id").notNull().references(() => episodes.id, { onDelete: "restrict" }),
  environmentId: uuid("environment_id").notNull().references(() => environments.id, { onDelete: "restrict" }),
  defaultVariantId: uuid("default_variant_id"),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.episodeId, t.environmentId] }),
  foreignKey({ name: "episode_environments_variant_fk", columns: [t.defaultVariantId, t.environmentId], foreignColumns: [environmentVariants.id, environmentVariants.environmentId] }).onDelete("restrict"),
]);

// =============================================================================
//  STRUCTURE NARRATIVE : épisode → séquence → scène (réutilisée par les modules suivants)
// =============================================================================

export const sequences = pgTable("sequences", {
  id: uuid("id").primaryKey().defaultRandom(),
  episodeId: uuid("episode_id").notNull().references(() => episodes.id, { onDelete: "restrict" }),
  position: integer("position").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("sequences_episode_idx").on(t.episodeId, t.position),
  uniqueIndex("sequences_id_episode_uq").on(t.id, t.episodeId),
]);

export const scenes = pgTable("scenes", {
  id: uuid("id").primaryKey().defaultRandom(),
  sequenceId: uuid("sequence_id").notNull(),
  /** Recopié depuis la séquence (garanti par clé composée) pour les contraintes ci-dessous. */
  episodeId: uuid("episode_id").notNull(),
  position: integer("position").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  environmentId: uuid("environment_id"),
  environmentVariantId: uuid("environment_variant_id"),
  cameraAngleId: uuid("camera_angle_id"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("scenes_sequence_idx").on(t.sequenceId, t.position),
  index("scenes_environment_idx").on(t.environmentId),
  uniqueIndex("scenes_id_episode_uq").on(t.id, t.episodeId),
  foreignKey({ name: "scenes_sequence_fk", columns: [t.sequenceId, t.episodeId], foreignColumns: [sequences.id, sequences.episodeId] }).onDelete("restrict").onUpdate("cascade"),
  // Le décor d'une scène doit être rattaché à son épisode.
  foreignKey({ name: "scenes_episode_environment_fk", columns: [t.episodeId, t.environmentId], foreignColumns: [episodeEnvironments.episodeId, episodeEnvironments.environmentId] }).onDelete("restrict"),
  // La variante et l'angle doivent appartenir AU décor de la scène.
  foreignKey({ name: "scenes_variant_fk", columns: [t.environmentVariantId, t.environmentId], foreignColumns: [environmentVariants.id, environmentVariants.environmentId] }).onDelete("restrict"),
  foreignKey({ name: "scenes_angle_fk", columns: [t.cameraAngleId, t.environmentId], foreignColumns: [environmentCameraAngles.id, environmentCameraAngles.environmentId] }).onDelete("restrict"),
  check("scenes_variant_needs_environment", sql`${t.environmentVariantId} is null or ${t.environmentId} is not null`),
  check("scenes_angle_needs_environment", sql`${t.cameraAngleId} is null or ${t.environmentId} is not null`),
]);

/** Personnages d'une scène : ils doivent faire partie de la distribution de l'épisode (clé composée). */
export const sceneCharacters = pgTable("scene_characters", {
  sceneId: uuid("scene_id").notNull(),
  episodeId: uuid("episode_id").notNull(),
  characterId: uuid("character_id").notNull(),
  note: text("note"),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.sceneId, t.characterId] }),
  foreignKey({ name: "scene_characters_scene_fk", columns: [t.sceneId, t.episodeId], foreignColumns: [scenes.id, scenes.episodeId] }).onDelete("restrict").onUpdate("cascade"),
  foreignKey({ name: "scene_characters_cast_fk", columns: [t.episodeId, t.characterId], foreignColumns: [episodeCharacters.episodeId, episodeCharacters.characterId] }).onDelete("restrict"),
]);

/** Références visuelles épinglées sur une scène (d'un personnage OU du décor). */
export const sceneReferences = pgTable("scene_references", {
  id: uuid("id").primaryKey().defaultRandom(),
  sceneId: uuid("scene_id").notNull().references(() => scenes.id, { onDelete: "restrict" }),
  characterReferenceId: uuid("character_reference_id").references(() => characterReferences.id, { onDelete: "restrict" }),
  environmentReferenceId: uuid("environment_reference_id").references(() => environmentReferences.id, { onDelete: "restrict" }),
  note: text("note"),
  createdAt: createdAt(),
}, (t) => [
  check("scene_references_exactly_one", sql`num_nonnulls(${t.characterReferenceId}, ${t.environmentReferenceId}) = 1`),
  uniqueIndex("scene_references_char_uq").on(t.sceneId, t.characterReferenceId).where(sql`${t.characterReferenceId} is not null`),
  uniqueIndex("scene_references_env_uq").on(t.sceneId, t.environmentReferenceId).where(sql`${t.environmentReferenceId} is not null`),
]);

// ---------- Phase 4.1 : Provider Hub (fournisseurs IA, identifiants chiffrés, catalogue) ----------

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const providerAccountStatus = pgEnum("provider_account_status", ["not_configured", "active", "error", "quota_exhausted"]);
export const credentialRevokeReason = pgEnum("credential_revoke_reason", ["replaced", "revoked_by_user", "master_key_lost"]);
export const generationKind = pgEnum("generation_kind", ["image", "video", "voice"]);

/** Un fournisseur activé par un compte. Un seul compte par (utilisateur, adaptateur). */
export const providerAccounts = pgTable("provider_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  adapterId: text("adapter_id").notNull(),
  status: providerAccountStatus("status").notNull().default("not_configured"),
  /** Code d'erreur normalisé (jamais le message brut du fournisseur). */
  lastErrorCode: text("last_error_code"),
  lastCheckAt: ts("last_check_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("provider_accounts_user_adapter_uq").on(t.userId, t.adapterId),
  uniqueIndex("provider_accounts_id_user_uq").on(t.id, t.userId),
  check("provider_accounts_adapter_format", sql`${t.adapterId} ~ '^[a-z0-9][a-z0-9-]{1,40}$'`),
  check("provider_accounts_error_has_code", sql`${t.status} <> 'error' or ${t.lastErrorCode} is not null`),
]);

/**
 * Identifiant d'un fournisseur (clé API), chiffré AES-256-GCM avec une clé maîtresse versionnée
 * qui n'est JAMAIS en base. Données associées (AAD) = id de la ligne + compte + utilisateur + adaptateur :
 * une ligne copiée vers un autre compte ne se déchiffre pas.
 * À la révocation ou au remplacement, le chiffré est effacé ; seul l'historique reste.
 */
export const providerCredentials = pgTable("provider_credentials", {
  id: uuid("id").primaryKey(),
  accountId: uuid("account_id").notNull(),
  userId: uuid("user_id").notNull(),
  keyVersion: text("key_version").notNull(),
  /** Empreinte publique de la clé maîtresse utilisée (détecte une mauvaise clé sous le même nom). */
  keyFingerprint: char("key_fingerprint", { length: 16 }).notNull(),
  ciphertext: bytea("ciphertext"),
  iv: bytea("iv"),
  authTag: bytea("auth_tag"),
  last4: text("last4").notNull(),
  createdAt: createdAt(),
  reencryptedAt: ts("reencrypted_at"),
  revokedAt: ts("revoked_at"),
  revokeReason: credentialRevokeReason("revoke_reason"),
}, (t) => [
  foreignKey({ name: "provider_credentials_account_same_user_fk", columns: [t.accountId, t.userId], foreignColumns: [providerAccounts.id, providerAccounts.userId] }).onDelete("restrict"),
  uniqueIndex("provider_credentials_one_active").on(t.accountId).where(sql`${t.revokedAt} is null`),
  index("provider_credentials_key_version_idx").on(t.keyVersion),
  check("provider_credentials_active_has_secret", sql`${t.revokedAt} is not null or (${t.ciphertext} is not null and ${t.iv} is not null and ${t.authTag} is not null)`),
  check("provider_credentials_revoked_is_wiped", sql`${t.revokedAt} is null or (${t.ciphertext} is null and ${t.iv} is null and ${t.authTag} is null and ${t.revokeReason} is not null)`),
  check("provider_credentials_iv_len", sql`${t.iv} is null or octet_length(${t.iv}) = 12`),
  check("provider_credentials_tag_len", sql`${t.authTag} is null or octet_length(${t.authTag}) = 16`),
  check("provider_credentials_last4_len", sql`char_length(${t.last4}) between 1 and 4`),
  check("provider_credentials_key_version_format", sql`${t.keyVersion} ~ '^v[0-9]{1,4}$'`),
]);

/** Catalogue des modèles, synchronisé depuis les manifestes des adaptateurs (jamais supprimé : marqué indisponible). */
export const providerModels = pgTable("provider_models", {
  id: uuid("id").primaryKey().defaultRandom(),
  adapterId: text("adapter_id").notNull(),
  modelId: text("model_id").notNull(),
  kind: generationKind("kind").notNull(),
  label: text("label").notNull(),
  capabilities: jsonb("capabilities").notNull().default({}),
  /** null = prix non communiqué par le fournisseur. Jamais de prix inventé. */
  pricing: jsonb("pricing"),
  available: boolean("available").notNull().default(true),
  isSimulated: boolean("is_simulated").notNull().default(false),
  docsUrl: text("docs_url"),
  verifiedAt: ts("verified_at"),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("provider_models_adapter_model_uq").on(t.adapterId, t.modelId),
  index("provider_models_kind_idx").on(t.kind, t.available),
]);

// ---------- Phase 4.2 : Prompt Factory (modèles de prompts versionnés, variables dynamiques) ----------

export const promptCategory = pgEnum("prompt_category", [
  "portrait", "full_body", "expression", "outfit", "environment", "object", "poster", "cinematic_shot",
  "character_animation", "camera_move", "dialogue_scene", "walk", "run", "reaction", "interaction", "transition", "ambience_shot",
  "voice", "dialogue", "ambience", "sound_effect", "music", "narration",
]);

/** Modèle de prompt réutilisable. Le texte est dans prompt_template_versions ; current_version_id = version utilisée. */
export const promptTemplates = pgTable("prompt_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  description: text("description"),
  category: promptCategory("category").notNull(),
  outputKind: generationKind("output_kind").notNull(),
  currentVersionId: uuid("current_version_id").references((): AnyPgColumn => promptTemplateVersions.id, { onDelete: "restrict" }),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  index("prompt_templates_owner_idx").on(t.ownerId, t.archivedAt, t.updatedAt),
  foreignKey({ name: "prompt_templates_current_same_template_fk", columns: [t.currentVersionId, t.id], foreignColumns: [promptTemplateVersions.id, promptTemplateVersions.templateId] }).onDelete("restrict"),
  check("prompt_templates_name_len", sql`char_length(${t.name}) between 1 and 200`),
  // La catégorie doit correspondre au type de sortie (même règle que dans @drama/shared).
  check("prompt_templates_category_kind", sql`(${t.outputKind} = 'image' and ${t.category} in ('portrait','full_body','expression','outfit','environment','object','poster','cinematic_shot'))
    or (${t.outputKind} = 'video' and ${t.category} in ('character_animation','camera_move','dialogue_scene','walk','run','reaction','interaction','transition','ambience_shot'))
    or (${t.outputKind} = 'voice' and ${t.category} in ('voice','dialogue','ambience','sound_effect','music','narration'))`),
]);

/** Version immuable d'un modèle : texte, variables, paramètres, modèles compatibles, statut de validation. */
export const promptTemplateVersions = pgTable("prompt_template_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  templateId: uuid("template_id").notNull().references(() => promptTemplates.id, { onDelete: "restrict" }),
  version: integer("version").notNull(),
  body: text("body").notNull(),
  /** [{ name, required, default, description }] — uniquement les variables présentes dans le texte. */
  variables: jsonb("variables").notNull().default([]),
  params: jsonb("params").notNull().default({}),
  /** ["fournisseur/modèle", …] — vérifiés contre le catalogue à l'enregistrement. */
  compatibleModels: jsonb("compatible_models").notNull().default([]),
  status: referenceStatus("status").notNull().default("draft"),
  note: text("note"),
  validatedAt: ts("validated_at"),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("prompt_template_versions_uq").on(t.templateId, t.version),
  uniqueIndex("prompt_template_versions_id_template_uq").on(t.id, t.templateId),
  check("prompt_template_versions_version_pos", sql`${t.version} > 0`),
  check("prompt_template_versions_body_len", sql`char_length(${t.body}) between 1 and 20000`),
  check("prompt_template_versions_json_shapes", sql`jsonb_typeof(${t.variables}) = 'array' and jsonb_typeof(${t.params}) = 'object' and jsonb_typeof(${t.compatibleModels}) = 'array'`),
  check("prompt_template_versions_validated_at", sql`(${t.status} = 'validated') = (${t.validatedAt} is not null)`),
]);
