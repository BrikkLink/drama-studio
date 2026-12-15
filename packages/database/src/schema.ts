// DRAMA STUDIO AI — schéma Phase 1 (fondation).
// Les tables des phases suivantes arrivent par migrations successives.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, type PgTableExtraConfigValue, bigint, boolean, char, check, customType, numeric, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid,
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
}, (t) => [
  index("projects_owner_idx").on(t.ownerId, t.archivedAt),
  // Phase 4.3 (ajout seul) : cible des clés composées « même propriétaire » (générations, budgets, coûts).
  uniqueIndex("projects_id_owner_uq").on(t.id, t.ownerId),
]);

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
  /**
   * Phase 4.6 — version VALIDÉE utilisée par défaut pour ce personnage (tous projets, tous épisodes).
   * La base refuse qu'elle pointe vers une version non validée ou d'une autre voix.
   */
  currentVersionId: uuid("current_version_id"),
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
  uniqueIndex("character_voices_id_char_uq").on(t.id, t.characterId),
  foreignKey({ name: "character_voices_current_same_voice_fk", columns: [t.currentVersionId, t.id], foreignColumns: [characterVoiceVersions.id, characterVoiceVersions.voiceId] }).onDelete("restrict"),
  uniqueIndex("character_voices_one_primary").on(t.characterId).where(sql`${t.isPrimary} and ${t.archivedAt} is null`),
  check("character_voices_clone_consent", sql`not ${t.isCloned} or ${t.consentConfirmed}`),
]);

/**
 * Phase 4.6 — fiche vocale VERSIONNÉE. Chaque version fige : moteur, modèle, voix, langue et accent DÉCLARÉS,
 * réglages (seulement ceux pris en charge), licence de la voix (copie au moment du choix), échantillon.
 * Une version validée ne change plus jamais (garde-fou dans la base) ; on en crée une nouvelle.
 */
export const characterVoiceVersions = pgTable("character_voice_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  voiceId: uuid("voice_id").notNull(),
  characterId: uuid("character_id").notNull(),
  version: integer("version").notNull(),
  adapterId: text("adapter_id").notNull(),
  modelId: text("model_id").notNull(),
  voiceKey: text("voice_key").notNull(),
  language: text("language").notNull(),
  accent: text("accent"),
  params: jsonb("params").notNull().default({}),
  license: jsonb("license").notNull(),
  sampleAssetVersionId: uuid("sample_asset_version_id").references(() => assetVersions.id, { onDelete: "restrict" }),
  basedOnVersionId: uuid("based_on_version_id"),
  status: referenceStatus("status").notNull().default("draft"),
  note: text("note"),
  validatedAt: ts("validated_at"),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("character_voice_versions_uq").on(t.voiceId, t.version),
  uniqueIndex("character_voice_versions_id_voice_uq").on(t.id, t.voiceId),
  // Phase 4.7 (ajout seul) : cible de la clé composée « réplique → version de voix du MÊME personnage ».
  uniqueIndex("character_voice_versions_id_char_uq").on(t.id, t.characterId),
  index("character_voice_versions_char_idx").on(t.characterId),
  foreignKey({ name: "character_voice_versions_voice_fk", columns: [t.voiceId, t.characterId], foreignColumns: [characterVoices.id, characterVoices.characterId] }).onDelete("restrict"),
  foreignKey({ name: "character_voice_versions_based_on_fk", columns: [t.basedOnVersionId, t.voiceId], foreignColumns: [t.id, t.voiceId] }).onDelete("restrict"),
  check("character_voice_versions_version", sql`${t.version} >= 1`),
  check("character_voice_versions_validated_at", sql`(${t.status} = 'validated') = (${t.validatedAt} is not null)`),
  check("character_voice_versions_language", sql`${t.language} ~ '^[a-z]{2,3}(-[A-Z]{2})?$'`),
  check("character_voice_versions_keys", sql`char_length(${t.adapterId}) between 1 and 64 and char_length(${t.modelId}) between 1 and 128 and char_length(${t.voiceKey}) between 1 and 128`),
  check("character_voice_versions_note", sql`${t.note} is null or char_length(${t.note}) <= 500`),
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

// =============================================================================
//  PHASE 4.7 — MISE EN SCÈNE : bible artistique de série, plans, temps de jeu, répliques, continuité
// =============================================================================

export const artStyleFamily = pgEnum("art_style_family", ["3d_toon", "stylized_2_5d", "2d_animation", "anime", "realistic", "stop_motion", "other"]);
export const shotSize = pgEnum("shot_size", [
  "extreme_wide", "wide", "full", "medium_wide", "medium", "medium_close", "close", "extreme_close", "insert", "over_shoulder", "two_shot", "pov",
]);
export const cameraMovement = pgEnum("camera_movement", ["static", "pan", "tilt", "dolly_in", "dolly_out", "truck", "crane", "handheld", "orbit", "zoom_in", "zoom_out", "tracking"]);
export const cameraHeight = pgEnum("camera_height", ["eye_level", "high", "low", "birds_eye", "worms_eye", "dutch"]);
export const shotTransition = pgEnum("shot_transition", ["cut", "fade", "dissolve", "match_cut", "whip_pan"]);
export const shotStatus = pgEnum("shot_status", ["draft", "ready", "locked"]);
export const beatKind = pgEnum("beat_kind", ["action", "reaction", "gesture", "look", "expression", "movement", "line", "pause", "camera"]);
export const beatTiming = pgEnum("beat_timing", ["after_previous", "with_previous"]);
export const bodyRegion = pgEnum("body_region", ["face", "eyes", "mouth", "head", "hands", "upper_body", "full_body"]);
export const screenPosition = pgEnum("screen_position", ["left", "center_left", "center", "center_right", "right", "background", "off_screen"]);
export const lipSyncMode = pgEnum("lip_sync_mode", ["on_screen", "off_screen", "voice_over"]);

/**
 * Bible artistique d'une série (projet). Plusieurs bibles possibles (multi-styles) ; une seule « principale »
 * par projet. Le contenu est dans art_direction_versions ; current_version_id = version VALIDÉE en service.
 */
export const artDirections = pgTable("art_directions", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  isPrimary: boolean("is_primary").notNull().default(false),
  currentVersionId: uuid("current_version_id"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  index("art_directions_project_idx").on(t.projectId),
  uniqueIndex("art_directions_one_primary").on(t.projectId).where(sql`${t.isPrimary} and ${t.archivedAt} is null`),
  foreignKey({ name: "art_directions_current_same_fk", columns: [t.currentVersionId, t.id], foreignColumns: [artDirectionVersions.id, artDirectionVersions.artDirectionId] }).onDelete("restrict"),
  check("art_directions_name", sql`char_length(${t.name}) between 1 and 120`),
]);

/** Version d'une bible. Validée ou rejetée, elle ne change plus (garde-fou dans la base). */
export const artDirectionVersions = pgTable("art_direction_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  artDirectionId: uuid("art_direction_id").notNull().references(() => artDirections.id, { onDelete: "restrict" }),
  version: integer("version").notNull(),
  status: referenceStatus("status").notNull().default("draft"),
  styleFamily: artStyleFamily("style_family").notNull(),
  /** Prompt de style permanent, injecté dans toutes les recettes de la série. */
  stylePrompt: text("style_prompt").notNull(),
  rendering: text("rendering"),
  palette: text("palette"),
  lighting: text("lighting"),
  cameraLanguage: text("camera_language"),
  characterDesign: text("character_design"),
  environmentDesign: text("environment_design"),
  forbidden: text("forbidden"),
  aspectRatio: text("aspect_ratio").notNull().default("9:16"),
  basedOnVersionId: uuid("based_on_version_id"),
  note: text("note"),
  validatedAt: ts("validated_at"),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("art_direction_versions_uq").on(t.artDirectionId, t.version),
  uniqueIndex("art_direction_versions_id_ad_uq").on(t.id, t.artDirectionId),
  foreignKey({ name: "art_direction_versions_based_on_fk", columns: [t.basedOnVersionId, t.artDirectionId], foreignColumns: [t.id, t.artDirectionId] }).onDelete("restrict"),
  check("art_direction_versions_version", sql`${t.version} >= 1`),
  check("art_direction_versions_validated_at", sql`(${t.status} = 'validated') = (${t.validatedAt} is not null)`),
  check("art_direction_versions_aspect", sql`${t.aspectRatio} ~ '^[0-9]{1,2}:[0-9]{1,2}$'`),
  check("art_direction_versions_lengths", sql`char_length(${t.stylePrompt}) between 1 and 4000
    and coalesce(char_length(${t.rendering}), 0) <= 2000 and coalesce(char_length(${t.palette}), 0) <= 2000
    and coalesce(char_length(${t.lighting}), 0) <= 2000 and coalesce(char_length(${t.cameraLanguage}), 0) <= 2000
    and coalesce(char_length(${t.characterDesign}), 0) <= 2000 and coalesce(char_length(${t.environmentDesign}), 0) <= 2000
    and coalesce(char_length(${t.forbidden}), 0) <= 2000 and coalesce(char_length(${t.note}), 0) <= 500`),
]);

/** Références de style d'une version de bible (fichiers de l'Asset Vault, aucune copie). Figées avec la version. */
export const artDirectionReferences = pgTable("art_direction_references", {
  id: uuid("id").primaryKey().defaultRandom(),
  versionId: uuid("version_id").notNull().references(() => artDirectionVersions.id, { onDelete: "restrict" }),
  assetVersionId: uuid("asset_version_id").notNull().references(() => assetVersions.id, { onDelete: "restrict" }),
  note: text("note"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("art_direction_references_uq").on(t.versionId, t.assetVersionId),
  check("art_direction_references_note", sql`${t.note} is null or char_length(${t.note}) <= 300`),
]);

/** Plan : unité de mise en scène sous une scène (caméra, durée, transition, continuité de lieu). */
export const shots = pgTable("shots", {
  id: uuid("id").primaryKey().defaultRandom(),
  sceneId: uuid("scene_id").notNull(),
  episodeId: uuid("episode_id").notNull(),
  position: integer("position").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  shotSize: shotSize("shot_size").notNull().default("medium"),
  cameraMovement: cameraMovement("camera_movement").notNull().default("static"),
  cameraHeight: cameraHeight("camera_height").notNull().default("eye_level"),
  /** Angle du décor de la scène (vérifié par l'API : même décor que la scène). */
  cameraAngleId: uuid("camera_angle_id").references(() => environmentCameraAngles.id, { onDelete: "restrict" }),
  lens: text("lens"),
  durationMs: integer("duration_ms").notNull().default(4000),
  transitionIn: shotTransition("transition_in").notNull().default("cut"),
  timeOfDay: timeOfDay("time_of_day"),
  weather: weather("weather"),
  continuityNote: text("continuity_note"),
  status: shotStatus("status").notNull().default("draft"),
  revision: integer("revision").notNull().default(1),
  /** Bible figée au verrouillage du plan (continuité de style garantie, même si la bible en service change ensuite). */
  lockedArtDirectionVersionId: uuid("locked_art_direction_version_id").references(() => artDirectionVersions.id, { onDelete: "restrict" }),
  lockedAt: ts("locked_at"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  index("shots_scene_idx").on(t.sceneId, t.position),
  uniqueIndex("shots_id_scene_uq").on(t.id, t.sceneId),
  foreignKey({ name: "shots_scene_fk", columns: [t.sceneId, t.episodeId], foreignColumns: [scenes.id, scenes.episodeId] }).onDelete("restrict").onUpdate("cascade"),
  check("shots_duration", sql`${t.durationMs} between 500 and 120000`),
  check("shots_revision", sql`${t.revision} >= 1`),
  check("shots_locked", sql`(${t.status} = 'locked') = (${t.lockedAt} is not null and ${t.lockedArtDirectionVersionId} is not null)`),
  check("shots_lengths", sql`char_length(${t.title}) between 1 and 200 and coalesce(char_length(${t.description}), 0) <= 4000
    and coalesce(char_length(${t.lens}), 0) <= 100 and coalesce(char_length(${t.continuityNote}), 0) <= 1000`),
]);

/** Personnages d'un plan (sous-ensemble de la scène) + état de continuité de chacun dans ce plan. */
export const shotCharacters = pgTable("shot_characters", {
  shotId: uuid("shot_id").notNull(),
  sceneId: uuid("scene_id").notNull(),
  characterId: uuid("character_id").notNull(),
  outfitId: uuid("outfit_id"),
  expressionId: uuid("expression_id"),
  screenPosition: screenPosition("screen_position").notNull().default("center"),
  props: text("props"),
  marks: text("marks"),
  /** Changement VOULU par rapport au plan précédent (la rupture n'est alors plus signalée comme une erreur). */
  continuityNote: text("continuity_note"),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  primaryKey({ columns: [t.shotId, t.characterId] }),
  foreignKey({ name: "shot_characters_shot_fk", columns: [t.shotId, t.sceneId], foreignColumns: [shots.id, shots.sceneId] }).onDelete("restrict"),
  foreignKey({ name: "shot_characters_in_scene_fk", columns: [t.sceneId, t.characterId], foreignColumns: [sceneCharacters.sceneId, sceneCharacters.characterId] }).onDelete("restrict"),
  foreignKey({ name: "shot_characters_outfit_fk", columns: [t.outfitId, t.characterId], foreignColumns: [characterOutfits.id, characterOutfits.characterId] }).onDelete("restrict"),
  foreignKey({ name: "shot_characters_expression_fk", columns: [t.expressionId, t.characterId], foreignColumns: [characterExpressions.id, characterExpressions.characterId] }).onDelete("restrict"),
  check("shot_characters_lengths", sql`coalesce(char_length(${t.props}), 0) <= 500 and coalesce(char_length(${t.marks}), 0) <= 500 and coalesce(char_length(${t.continuityNote}), 0) <= 500`),
]);

/**
 * Temps de jeu : unité ordonnée de la mise en scène d'un plan (action, réaction, regard, geste, expression,
 * mouvement, réplique, pause, caméra). L'ordre temporel = position + enchaînement (après / en même temps que le précédent).
 */
export const shotBeats = pgTable("shot_beats", {
  id: uuid("id").primaryKey().defaultRandom(),
  shotId: uuid("shot_id").notNull().references(() => shots.id, { onDelete: "restrict" }),
  position: integer("position").notNull(),
  kind: beatKind("kind").notNull(),
  timing: beatTiming("timing").notNull().default("after_previous"),
  characterId: uuid("character_id"),
  targetCharacterId: uuid("target_character_id"),
  expressionId: uuid("expression_id"),
  bodyRegion: bodyRegion("body_region"),
  description: text("description"),
  intention: text("intention"),
  intensity: integer("intensity"),
  durationMs: integer("duration_ms"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  index("shot_beats_shot_idx").on(t.shotId, t.position),
  uniqueIndex("shot_beats_id_shot_char_uq").on(t.id, t.shotId, t.characterId),
  foreignKey({ name: "shot_beats_character_fk", columns: [t.shotId, t.characterId], foreignColumns: [shotCharacters.shotId, shotCharacters.characterId] }).onDelete("restrict"),
  foreignKey({ name: "shot_beats_target_fk", columns: [t.shotId, t.targetCharacterId], foreignColumns: [shotCharacters.shotId, shotCharacters.characterId] }).onDelete("restrict"),
  foreignKey({ name: "shot_beats_expression_fk", columns: [t.expressionId, t.characterId], foreignColumns: [characterExpressions.id, characterExpressions.characterId] }).onDelete("restrict"),
  check("shot_beats_character_rule", sql`case when ${t.kind} in ('pause', 'camera') then ${t.characterId} is null else ${t.characterId} is not null end`),
  check("shot_beats_target_rule", sql`${t.targetCharacterId} is null or (${t.characterId} is not null and ${t.targetCharacterId} <> ${t.characterId})`),
  check("shot_beats_expression_rule", sql`(${t.kind} <> 'expression' or ${t.expressionId} is not null or ${t.description} is not null)`),
  check("shot_beats_intensity", sql`${t.intensity} is null or ${t.intensity} between 1 and 5`),
  check("shot_beats_duration", sql`${t.durationMs} is null or ${t.durationMs} between 100 and 60000`),
  check("shot_beats_lengths", sql`coalesce(char_length(${t.description}), 0) <= 2000 and coalesce(char_length(${t.intention}), 0) <= 1000`),
]);

/**
 * Réplique (temps de jeu de type « line ») : texte, jeu, prononciation, et la VERSION DE VOIX figée à l'écriture.
 * Préparée pour la synchronisation labiale (mode, durée mesurée après synthèse).
 */
export const dialogueLines = pgTable("dialogue_lines", {
  beatId: uuid("beat_id").primaryKey(),
  shotId: uuid("shot_id").notNull(),
  characterId: uuid("character_id").notNull(),
  text: text("text").notNull(),
  delivery: text("delivery"),
  pronunciation: text("pronunciation"),
  language: text("language"),
  voiceVersionId: uuid("voice_version_id"),
  lipSync: lipSyncMode("lip_sync").notNull().default("on_screen"),
  /** Renseignée plus tard, après synthèse réelle (phase lip sync). */
  measuredDurationMs: integer("measured_duration_ms"),
  // ---- Phase 4.8 (ajouts) : interprétation et synchronisation.
  /** Fichier audio de la réplique (Asset Vault) ; sa durée lue techniquement devient la durée MESURÉE. */
  audioAssetVersionId: uuid("audio_asset_version_id").references(() => assetVersions.id, { onDelete: "restrict" }),
  rate: real("rate").notNull().default(1),
  articulation: real("articulation").notNull().default(1),
  pauseBeforeMs: integer("pause_before_ms").notNull().default(0),
  pauseAfterMs: integer("pause_after_ms").notNull().default(0),
  /** Décalage son / image voulu (ms, + = son en avance). */
  syncOffsetMs: integer("sync_offset_ms").notNull().default(0),
  emotion: text("emotion"),
  /** Réplique coupée par un changement de plan : cette partie continue celle-ci (clé étrangère écrite à la main). */
  continuesFromBeatId: uuid("continues_from_beat_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  index("dialogue_lines_shot_idx").on(t.shotId),
  uniqueIndex("dialogue_lines_beat_char_uq").on(t.beatId, t.characterId),
  check("dialogue_lines_perf", sql`${t.rate} between 0.5 and 2 and ${t.articulation} between 0.3 and 1.5
    and ${t.pauseBeforeMs} between 0 and 5000 and ${t.pauseAfterMs} between 0 and 5000 and ${t.syncOffsetMs} between -500 and 500
    and coalesce(char_length(${t.emotion}), 0) <= 80 and (${t.continuesFromBeatId} is null or ${t.continuesFromBeatId} <> ${t.beatId})`),
  foreignKey({ name: "dialogue_lines_beat_fk", columns: [t.beatId, t.shotId, t.characterId], foreignColumns: [shotBeats.id, shotBeats.shotId, shotBeats.characterId] }).onDelete("restrict"),
  foreignKey({ name: "dialogue_lines_voice_same_char_fk", columns: [t.voiceVersionId, t.characterId], foreignColumns: [characterVoiceVersions.id, characterVoiceVersions.characterId] }).onDelete("restrict"),
  check("dialogue_lines_text", sql`char_length(${t.text}) between 1 and 2000`),
  check("dialogue_lines_language", sql`${t.language} is null or ${t.language} ~ '^[a-z]{2,3}(-[A-Z]{2})?$'`),
  check("dialogue_lines_lengths", sql`coalesce(char_length(${t.delivery}), 0) <= 500 and coalesce(char_length(${t.pronunciation}), 0) <= 500`),
  check("dialogue_lines_measured", sql`${t.measuredDurationMs} is null or ${t.measuredDurationMs} between 100 and 120000`),
]);

/** Historique d'un plan : instantané complet après chaque modification (ajout seul). */
export const shotRevisions = pgTable("shot_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  shotId: uuid("shot_id").notNull().references(() => shots.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull(),
  reason: text("reason").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("shot_revisions_uq").on(t.shotId, t.revision)]);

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
  // Phase 4.3 (ajout seul) : une génération ne peut viser que le modèle de prompt de son propriétaire.
  uniqueIndex("prompt_templates_id_owner_uq").on(t.id, t.ownerId),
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

// ---------- Phase 4.3 : moteur de génération (file, tentatives, historique, résultats, coûts, budgets) ----------
// File stockée dans PostgreSQL : état, résultat et coût d'une génération changent dans UNE transaction
// (aucune double exécution ni double facturation après un redémarrage). Voir ARCHITECTURE.md.

export const generationStatus = pgEnum("generation_status", ["queued", "preparing", "running", "succeeded", "failed", "cancelled"]);
export const attemptStatus = pgEnum("generation_attempt_status", ["submitting", "running", "succeeded", "failed", "abandoned"]);
export const costType = pgEnum("cost_type", ["estimated", "actual"]);
export const costNature = pgEnum("cost_nature", ["real", "simulated"]);
export const budgetScope = pgEnum("budget_scope", ["user", "project", "episode"]);
export const budgetPeriod = pgEnum("budget_period", ["month", "total"]);
const money = (name: string) => numeric(name, { precision: 14, scale: 6 });
/** Montants de coûts : 10 décimales, pour ne jamais arrondir un tarif publié (ex. 0,0006336 $ par image). */
const costMoney = (name: string) => numeric(name, { precision: 20, scale: 10 });

/** Une demande de génération. Le prompt rendu est figé à la création. */
export const generationRequests = pgTable("generation_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  projectId: uuid("project_id"),
  episodeId: uuid("episode_id").references(() => episodes.id, { onDelete: "restrict" }),
  sceneId: uuid("scene_id").references(() => scenes.id, { onDelete: "restrict" }),
  /** Phase 4.7 — plan d'origine (la base garantit qu'il appartient à la scène de la demande). */
  shotId: uuid("shot_id"),
  templateId: uuid("template_id").notNull(),
  templateVersionId: uuid("template_version_id").notNull(),
  adapterId: text("adapter_id").notNull(),
  modelId: text("model_id").notNull(),
  kind: generationKind("kind").notNull(),
  renderedPrompt: text("rendered_prompt").notNull(),
  params: jsonb("params").notNull().default({}),
  /** Identifiants du contexte (personnage, décor, scène…) tels que vérifiés à la création. */
  context: jsonb("context").notNull().default({}),
  /** Versions de fichiers (asset_versions) envoyées comme images de référence. */
  referenceAssetVersionIds: jsonb("reference_asset_version_ids").notNull().default([]),
  costNature: costNature("cost_nature").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  requestHash: char("request_hash", { length: 64 }).notNull(),
  status: generationStatus("status").notNull().default("queued"),
  attemptCount: integer("attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  manualRetries: integer("manual_retries").notNull().default(0),
  nextRunAt: ts("next_run_at").notNull().defaultNow(),
  /** Bail du travailleur qui traite la demande ; expiré = demande reprise par un autre. */
  leaseOwner: text("lease_owner"),
  leaseExpiresAt: ts("lease_expires_at"),
  deadlineAt: ts("deadline_at").notNull(),
  cancelRequestedAt: ts("cancel_requested_at"),
  lastErrorCode: text("last_error_code"),
  lastErrorMessage: text("last_error_message"),
  budgetOverride: boolean("budget_override").notNull().default(false),
  /**
   * Phase 4.4 — issue de l'envoi inconnue chez un fournisseur SANS idempotence (réponse perdue, délai, coupure).
   * Le moteur ne renvoie jamais automatiquement : la demande reste « échouée » jusqu'à une résolution explicite.
   */
  outcomeUnknown: boolean("outcome_unknown").notNull().default(false),
  /** not_executed (rien n'a tourné) · executed (a tourné, résultat perdu, coût confirmé) · resubmitted (relancée, risque de doublon accepté). */
  unknownResolution: text("unknown_resolution"),
  unknownResolvedAt: ts("unknown_resolved_at"),
  /**
   * Phase 4.5 bis — issue précise d'une annulation (status = cancelled) :
   *  before_submit          rien n'a été envoyé au fournisseur (aucun coût possible) ;
   *  remote_cancelled       annulation RÉELLE confirmée par le fournisseur ;
   *  watching               suivi local arrêté, la tâche distante continue peut-être : le moteur l'OBSERVE en lecture seule ;
   *  completed_after_cancel le fournisseur a terminé malgré l'annulation locale (coût dû, résultat gardé en brouillon) ;
   *  failed_after_cancel    le fournisseur a échoué ou refusé après l'annulation locale ;
   *  remote_unknown         impossible de savoir ce qu'est devenue la tâche distante (à trancher par l'utilisateur).
   * NULL pour les annulations antérieures à cette phase (issue distante non suivie).
   */
  cancelState: text("cancel_state"),
  /** Fin de l'observation d'une tâche distante après annulation locale (cancel_state = watching). */
  watchUntil: ts("watch_until"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("generation_requests_idem_uq").on(t.ownerId, t.idempotencyKey),
  index("generation_requests_shot_idx").on(t.shotId),
  foreignKey({ name: "generation_requests_shot_same_scene_fk", columns: [t.shotId, t.sceneId], foreignColumns: [shots.id, shots.sceneId] }).onDelete("restrict"),
  uniqueIndex("generation_requests_id_owner_uq").on(t.id, t.ownerId),
  uniqueIndex("generation_requests_id_nature_uq").on(t.id, t.costNature),
  index("generation_requests_queue_idx").on(t.status, t.nextRunAt),
  index("generation_requests_owner_idx").on(t.ownerId, t.createdAt),
  foreignKey({ name: "generation_requests_project_same_owner_fk", columns: [t.projectId, t.ownerId], foreignColumns: [projects.id, projects.ownerId] }).onDelete("restrict"),
  foreignKey({ name: "generation_requests_template_same_owner_fk", columns: [t.templateId, t.ownerId], foreignColumns: [promptTemplates.id, promptTemplates.ownerId] }).onDelete("restrict"),
  foreignKey({ name: "generation_requests_version_same_template_fk", columns: [t.templateVersionId, t.templateId], foreignColumns: [promptTemplateVersions.id, promptTemplateVersions.templateId] }).onDelete("restrict"),
  check("generation_requests_terminal_finished", sql`(${t.status} in ('succeeded','failed','cancelled')) = (${t.finishedAt} is not null)`),
  check("generation_requests_lease_pair", sql`(${t.leaseOwner} is null) = (${t.leaseExpiresAt} is null)`),
  check("generation_requests_failed_has_code", sql`${t.status} <> 'failed' or ${t.lastErrorCode} is not null`),
  check("generation_requests_attempts", sql`${t.attemptCount} between 0 and 50 and ${t.maxAttempts} between 1 and 10 and ${t.manualRetries} between 0 and 20`),
  check("generation_requests_idem_format", sql`char_length(${t.idempotencyKey}) between 8 and 128`),
  check("generation_requests_prompt_len", sql`char_length(${t.renderedPrompt}) between 1 and 20000`),
  check("generation_requests_cancel_state", sql`${t.cancelState} is null or (${t.status} = 'cancelled' and ${t.cancelState} in ('before_submit','remote_cancelled','watching','completed_after_cancel','failed_after_cancel','remote_unknown'))`),
  check("generation_requests_watch_until", sql`(${t.cancelState} = 'watching') = (${t.watchUntil} is not null)`),
  check("generation_requests_unknown_resolution", sql`(${t.unknownResolution} is null or (${t.outcomeUnknown} and ${t.unknownResolution} in ('not_executed','executed','resubmitted')))
    and ((${t.unknownResolution} is null) = (${t.unknownResolvedAt} is null))`),
]);

/** Chaque essai chez le fournisseur. La clé de soumission est enregistrée AVANT l'appel (reprise sans double soumission). */
export const generationAttempts = pgTable("generation_attempts", {
  id: uuid("id").primaryKey().defaultRandom(),
  requestId: uuid("request_id").notNull().references(() => generationRequests.id, { onDelete: "restrict" }),
  attemptNo: integer("attempt_no").notNull(),
  status: attemptStatus("status").notNull().default("submitting"),
  submitKey: text("submit_key").notNull(),
  remoteJobId: text("remote_job_id"),
  /** Nombre d'envois avec CETTE clé (réponse perdue → on redemande avec la même clé, sans nouvelle exécution). */
  submitTries: integer("submit_tries").notNull().default(0),
  workerId: text("worker_id").notNull(),
  startedAt: ts("started_at").notNull().defaultNow(),
  submittedAt: ts("submitted_at"),
  finishedAt: ts("finished_at"),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  retryable: boolean("retryable"),
  /** Phase 4.5 — coût annoncé par le fournisseur à la CRÉATION de la tâche (ex. Resp.credits PixVerse converti). */
  reportedCost: costMoney("reported_cost"),
  reportedCurrency: char("reported_currency", { length: 3 }),
}, (t): PgTableExtraConfigValue[] => [
  check("generation_attempts_reported_pair", sql`(${t.reportedCost} is null) = (${t.reportedCurrency} is null) and (${t.reportedCost} is null or ${t.reportedCost} >= 0)`),
  uniqueIndex("generation_attempts_no_uq").on(t.requestId, t.attemptNo),
  uniqueIndex("generation_attempts_id_request_uq").on(t.id, t.requestId),
  uniqueIndex("generation_attempts_submit_key_uq").on(t.submitKey),
  check("generation_attempts_no_pos", sql`${t.attemptNo} > 0`),
  check("generation_attempts_finished", sql`(${t.status} in ('succeeded','failed','abandoned')) = (${t.finishedAt} is not null)`),
  check("generation_attempts_failed_code", sql`${t.status} not in ('failed','abandoned') or ${t.errorCode} is not null`),
]);

/** Historique des changements d'état : écrit par un déclencheur PostgreSQL, jamais modifiable ni supprimable. */
export const generationEvents = pgTable("generation_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  requestId: uuid("request_id").notNull().references(() => generationRequests.id, { onDelete: "restrict" }),
  fromStatus: generationStatus("from_status"),
  toStatus: generationStatus("to_status").notNull(),
  attemptNo: integer("attempt_no"),
  actor: text("actor").notNull(),
  reason: text("reason"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().default(sql`clock_timestamp()`),
}, (t) => [index("generation_events_request_idx").on(t.requestId, t.createdAt)]);

/** Fichiers obtenus, rangés dans l'Asset Vault. Un seul résultat par position : aucun doublon après une reprise. */
export const generationResults = pgTable("generation_results", {
  id: uuid("id").primaryKey().defaultRandom(),
  requestId: uuid("request_id").notNull(),
  attemptId: uuid("attempt_id").notNull(),
  position: integer("position").notNull(),
  assetId: uuid("asset_id").notNull().references(() => assets.id, { onDelete: "restrict" }),
  assetVersionId: uuid("asset_version_id").notNull().references(() => assetVersions.id, { onDelete: "restrict" }),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("generation_results_position_uq").on(t.requestId, t.position),
  foreignKey({ name: "generation_results_attempt_same_request_fk", columns: [t.attemptId, t.requestId], foreignColumns: [generationAttempts.id, generationAttempts.requestId] }).onDelete("restrict"),
  check("generation_results_position_pos", sql`${t.position} >= 0`),
]);

/**
 * Journal des coûts : non modifiable (déclencheur). Estimé à la création, réel à la fin d'un essai.
 * « nature » sépare le réel du simulé : un coût simulé n'est jamais additionné à une dépense réelle.
 * amount null = prix non communiqué (jamais inventé).
 */
export const costRecords = pgTable("cost_records", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull(),
  requestId: uuid("request_id").notNull(),
  attemptId: uuid("attempt_id"),
  projectId: uuid("project_id"),
  episodeId: uuid("episode_id").references(() => episodes.id, { onDelete: "restrict" }),
  adapterId: text("adapter_id").notNull(),
  modelId: text("model_id").notNull(),
  type: costType("type").notNull(),
  nature: costNature("nature").notNull(),
  amount: costMoney("amount"),
  currency: char("currency", { length: 3 }).notNull().default("EUR"),
  unit: text("unit"),
  quantity: numeric("quantity", { precision: 14, scale: 4 }),
  source: text("source").notNull(),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ name: "cost_records_request_same_owner_fk", columns: [t.requestId, t.ownerId], foreignColumns: [generationRequests.id, generationRequests.ownerId] }).onDelete("restrict"),
  foreignKey({ name: "cost_records_attempt_same_request_fk", columns: [t.attemptId, t.requestId], foreignColumns: [generationAttempts.id, generationAttempts.requestId] }).onDelete("restrict"),
  foreignKey({ name: "cost_records_project_same_owner_fk", columns: [t.projectId, t.ownerId], foreignColumns: [projects.id, projects.ownerId] }).onDelete("restrict"),
  // Phase 4.4 : la nature d'un coût est CELLE de sa demande (réel ↔ simulé), imposée par la base.
  foreignKey({ name: "cost_records_same_nature_fk", columns: [t.requestId, t.nature], foreignColumns: [generationRequests.id, generationRequests.costNature] }).onDelete("restrict"),
  uniqueIndex("cost_records_one_estimate").on(t.requestId).where(sql`${t.type} = 'estimated'`),
  uniqueIndex("cost_records_id_request_owner_uq").on(t.id, t.requestId, t.ownerId),
  uniqueIndex("cost_records_one_actual_per_attempt").on(t.attemptId).where(sql`${t.type} = 'actual'`),
  index("cost_records_owner_idx").on(t.ownerId, t.nature, t.createdAt),
  check("cost_records_amount_pos", sql`${t.amount} is null or ${t.amount} >= 0`),
  check("cost_records_actual_has_attempt", sql`(${t.type} = 'actual') = (${t.attemptId} is not null)`),
  check("cost_records_source", sql`${t.source} in ('published','reported','unknown','presumed','confirmed')`),
  check("cost_records_currency", sql`${t.currency} in ('EUR','USD')`),
]);

/**
 * Phase 4.5 bis — remboursements, en AJOUT SEUL. Chaque ligne est un nouvel état du remboursement d'un coût réel :
 *  unknown   remboursement possible mais NON confirmé (jamais déduit) ;
 *  confirmed remboursement constaté (montant ≤ coût, même devise) → seul cas qui réduit le coût net ;
 *  refused   constaté qu'il n'y a pas de remboursement.
 * Un état final (confirmed / refused) ne peut plus être suivi d'un autre (contrôlé par la base).
 */
export const refundRecords = pgTable("refund_records", {
  id: uuid("id").primaryKey().defaultRandom(),
  seq: bigint("seq", { mode: "number" }).notNull().generatedAlwaysAsIdentity(),
  ownerId: uuid("owner_id").notNull(),
  requestId: uuid("request_id").notNull(),
  costRecordId: uuid("cost_record_id").notNull(),
  nature: costNature("nature").notNull(),
  status: text("status").notNull(),
  amount: costMoney("amount"),
  currency: char("currency", { length: 3 }).notNull(),
  /** provider_policy : ouvert par le moteur (le fournisseur peut rembourser) · user : constaté par l'utilisateur · simulated : fournisseur simulé. */
  source: text("source").notNull(),
  note: text("note"),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ name: "refund_records_cost_fk", columns: [t.costRecordId, t.requestId, t.ownerId], foreignColumns: [costRecords.id, costRecords.requestId, costRecords.ownerId] }).onDelete("restrict"),
  foreignKey({ name: "refund_records_same_nature_fk", columns: [t.requestId, t.nature], foreignColumns: [generationRequests.id, generationRequests.costNature] }).onDelete("restrict"),
  index("refund_records_cost_idx").on(t.costRecordId, t.seq),
  index("refund_records_owner_idx").on(t.ownerId, t.nature),
  check("refund_records_status", sql`${t.status} in ('unknown','confirmed','refused')`),
  check("refund_records_amount", sql`(${t.status} = 'confirmed') = (${t.amount} is not null) and (${t.amount} is null or ${t.amount} > 0)`),
  check("refund_records_source", sql`${t.source} in ('provider_policy','user','simulated')`),
  check("refund_records_currency", sql`${t.currency} in ('EUR','USD')`),
  check("refund_records_note", sql`${t.note} is null or char_length(${t.note}) <= 500`),
]);

/** Plafonds de dépense. Un budget « real » ne compte que les coûts réels ; « simulated » que les simulés. */
export const budgets = pgTable("budgets", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  scope: budgetScope("scope").notNull(),
  projectId: uuid("project_id"),
  episodeId: uuid("episode_id").references(() => episodes.id, { onDelete: "restrict" }),
  period: budgetPeriod("period").notNull(),
  nature: costNature("nature").notNull(),
  limitAmount: money("limit_amount").notNull(),
  currency: char("currency", { length: 3 }).notNull().default("EUR"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  foreignKey({ name: "budgets_project_same_owner_fk", columns: [t.projectId, t.ownerId], foreignColumns: [projects.id, projects.ownerId] }).onDelete("restrict"),
  uniqueIndex("budgets_one_active").on(t.ownerId, t.scope, sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    sql`coalesce(${t.episodeId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.period, t.nature).where(sql`${t.archivedAt} is null`),
  check("budgets_scope_target", sql`(${t.scope} = 'user' and ${t.projectId} is null and ${t.episodeId} is null)
    or (${t.scope} = 'project' and ${t.projectId} is not null and ${t.episodeId} is null)
    or (${t.scope} = 'episode' and ${t.episodeId} is not null and ${t.projectId} is null)`),
  check("budgets_limit_pos", sql`${t.limitAmount} > 0`),
  check("budgets_currency", sql`${t.currency} in ('EUR','USD')`),
]);

/** Dépassement de budget accepté explicitement par l'utilisateur (trace). */
export const budgetOverrides = pgTable("budget_overrides", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull(),
  requestId: uuid("request_id").notNull(),
  budgetId: uuid("budget_id").notNull().references(() => budgets.id, { onDelete: "restrict" }),
  limitAmount: money("limit_amount").notNull(),
  projectedAmount: money("projected_amount"),
  reason: text("reason").notNull(),
  confirmedAt: createdAt(),
}, (t) => [
  foreignKey({ name: "budget_overrides_request_same_owner_fk", columns: [t.requestId, t.ownerId], foreignColumns: [generationRequests.id, generationRequests.ownerId] }).onDelete("restrict"),
  uniqueIndex("budget_overrides_uq").on(t.requestId, t.budgetId),
]);

// =============================================================================
//  PHASE 4.8 — SYNCHRONISATION LABIALE ET PERFORMANCE DE PERSONNAGE
// =============================================================================

/**
 * Piste labiale VERSIONNÉE d'une réplique : phonèmes, visèmes, syllabes, pauses, images clés de bouche.
 * Calculée (jamais modifiée à la main) ; validée = figée. La réplique peut être supprimée : la piste reste
 * dans l'historique (beat_id remis à NULL par la base, clé étrangère écrite à la main dans 0012).
 */
export const lipsyncTracks = pgTable("lipsync_tracks", {
  id: uuid("id").primaryKey().defaultRandom(),
  beatId: uuid("beat_id"),
  shotId: uuid("shot_id").notNull().references(() => shots.id, { onDelete: "restrict" }),
  characterId: uuid("character_id").notNull().references(() => characters.id, { onDelete: "restrict" }),
  version: integer("version").notNull(),
  status: referenceStatus("status").notNull().default("draft"),
  voiceVersionId: uuid("voice_version_id"),
  audioAssetVersionId: uuid("audio_asset_version_id").references(() => assetVersions.id, { onDelete: "restrict" }),
  durationMs: integer("duration_ms").notNull(),
  durationSource: text("duration_source").notNull(),
  generator: text("generator").notNull(),
  /** Empreinte des entrées (texte, rythme, articulation, langue, audio) : différente = piste obsolète. */
  inputHash: char("input_hash", { length: 64 }).notNull(),
  data: jsonb("data").notNull(),
  note: text("note"),
  validatedAt: ts("validated_at"),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("lipsync_tracks_uq").on(t.beatId, t.version),
  index("lipsync_tracks_shot_idx").on(t.shotId),
  foreignKey({ name: "lipsync_tracks_voice_same_char_fk", columns: [t.voiceVersionId, t.characterId], foreignColumns: [characterVoiceVersions.id, characterVoiceVersions.characterId] }).onDelete("restrict"),
  check("lipsync_tracks_version", sql`${t.version} >= 1`),
  check("lipsync_tracks_validated_at", sql`(${t.status} = 'validated') = (${t.validatedAt} is not null)`),
  check("lipsync_tracks_duration", sql`${t.durationMs} between 100 and 120000 and ${t.durationSource} in ('estimated', 'measured')`),
  check("lipsync_tracks_note", sql`${t.note} is null or char_length(${t.note}) <= 500`),
]);

/**
 * Performance VERSIONNÉE d'un plan (visage, corps, interprétation de chaque personnage) calculée depuis la mise en
 * scène, les pistes labiales et les directions de jeu. Validée = figée (« performance verrouillée »).
 */
export const shotPerformances = pgTable("shot_performances", {
  id: uuid("id").primaryKey().defaultRandom(),
  shotId: uuid("shot_id").notNull().references(() => shots.id, { onDelete: "restrict" }),
  version: integer("version").notNull(),
  status: referenceStatus("status").notNull().default("draft"),
  /** Révision du plan au moment du calcul : différente de la révision actuelle = performance obsolète. */
  shotRevision: integer("shot_revision").notNull(),
  artDirectionVersionId: uuid("art_direction_version_id").references(() => artDirectionVersions.id, { onDelete: "restrict" }),
  directions: jsonb("directions").notNull().default({}),
  data: jsonb("data").notNull(),
  hash: char("hash", { length: 64 }).notNull(),
  note: text("note"),
  validatedAt: ts("validated_at"),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("shot_performances_uq").on(t.shotId, t.version),
  check("shot_performances_version", sql`${t.version} >= 1 and ${t.shotRevision} >= 1`),
  check("shot_performances_validated_at", sql`(${t.status} = 'validated') = (${t.validatedAt} is not null)`),
  check("shot_performances_note", sql`${t.note} is null or char_length(${t.note}) <= 500`),
]);

export const lipsyncJobStatus = pgEnum("lipsync_job_status", ["pending", "preparing", "running", "completed", "failed", "canceled"]);

/** Tâche de synchronisation labiale (moteur interchangeable), mêmes garanties que le moteur de génération 4.3. */
export const lipsyncJobs = pgTable("lipsync_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  shotId: uuid("shot_id").notNull().references(() => shots.id, { onDelete: "restrict" }),
  trackId: uuid("track_id").notNull().references(() => lipsyncTracks.id, { onDelete: "restrict" }),
  adapterId: text("adapter_id").notNull(),
  modelId: text("model_id").notNull(),
  status: lipsyncJobStatus("status").notNull().default("pending"),
  idempotencyKey: text("idempotency_key").notNull(),
  requestHash: char("request_hash", { length: 64 }).notNull(),
  /** Entrées figées à la création : piste, audio, voix, durée, décalage, paramètres. */
  input: jsonb("input").notNull(),
  attemptCount: integer("attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  /** Envois effectués pour la tentative en cours (noté AVANT l'appel). */
  submitTries: integer("submit_tries").notNull().default(0),
  remoteJobId: text("remote_job_id"),
  nextRunAt: ts("next_run_at").notNull().defaultNow(),
  leaseOwner: text("lease_owner"),
  leaseExpiresAt: ts("lease_expires_at"),
  deadlineAt: ts("deadline_at").notNull(),
  cancelRequestedAt: ts("cancel_requested_at"),
  outcomeUnknown: boolean("outcome_unknown").notNull().default(false),
  unknownResolution: text("unknown_resolution"),
  costNature: costNature("cost_nature").notNull(),
  estimatedAmount: costMoney("estimated_amount"),
  actualAmount: costMoney("actual_amount"),
  currency: text("currency").notNull().default("EUR"),
  result: jsonb("result"),
  lastErrorCode: text("last_error_code"),
  lastErrorMessage: text("last_error_message"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("lipsync_jobs_idem_uq").on(t.ownerId, t.idempotencyKey),
  index("lipsync_jobs_queue_idx").on(t.status, t.nextRunAt),
  index("lipsync_jobs_shot_idx").on(t.shotId),
  check("lipsync_jobs_unknown", sql`${t.unknownResolution} is null or ${t.unknownResolution} in ('not_executed', 'executed', 'resubmitted')`),
  check("lipsync_jobs_finished", sql`(${t.status} in ('completed', 'failed', 'canceled')) = (${t.finishedAt} is not null)`),
  check("lipsync_jobs_currency", sql`${t.currency} in ('EUR', 'USD')`),
]);

/** Historique des tâches de lip sync : écrit par la base à chaque changement d'état (ajout seul). */
export const lipsyncJobEvents = pgTable("lipsync_job_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  jobId: uuid("job_id").notNull().references(() => lipsyncJobs.id, { onDelete: "restrict" }),
  fromStatus: lipsyncJobStatus("from_status"),
  toStatus: lipsyncJobStatus("to_status").notNull(),
  actor: text("actor").notNull(),
  note: text("note"),
  at: ts("at").notNull().defaultNow(),
}, (t) => [index("lipsync_job_events_job_idx").on(t.jobId, t.at)]);


// ============================================================================================================
// Phase 4.9 — worker média (FFmpeg en opérations fermées)
// ============================================================================================================

export const mediaJobStatus = pgEnum("media_job_status", ["pending", "running", "completed", "failed", "canceled"]);

/**
 * Tâche du worker média : une opération de la liste fermée (`check`, `trim`, `mix_lines`, `assemble`,
 * `render_final`), entrées = versions de l'Asset Vault du même compte (figées), sortie = NOUVELLE ressource.
 * Mêmes garanties de file que les générations (bail, reprise, historique écrit par la base).
 */
export const mediaJobs = pgTable("media_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "restrict" }),
  sceneId: uuid("scene_id").references(() => scenes.id, { onDelete: "restrict" }),
  shotId: uuid("shot_id").references(() => shots.id, { onDelete: "restrict" }),
  op: text("op").notNull(),
  /** Opération validée, références remplacées par des versions précises (figées). */
  spec: jsonb("spec").notNull(),
  /** Versions de l'Asset Vault lues par la tâche (contrôle du propriétaire à l'exécution). */
  inputVersionIds: jsonb("input_version_ids").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  requestHash: char("request_hash", { length: 64 }).notNull(),
  status: mediaJobStatus("status").notNull().default("pending"),
  attemptCount: integer("attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(2),
  nextRunAt: ts("next_run_at").notNull().defaultNow(),
  leaseOwner: text("lease_owner"),
  leaseExpiresAt: ts("lease_expires_at"),
  cancelRequestedAt: ts("cancel_requested_at"),
  result: jsonb("result"),
  outputAssetVersionId: uuid("output_asset_version_id").references(() => assetVersions.id, { onDelete: "restrict" }),
  lastErrorCode: text("last_error_code"),
  lastErrorMessage: text("last_error_message"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("media_jobs_idem_uq").on(t.ownerId, t.idempotencyKey),
  index("media_jobs_queue_idx").on(t.status, t.nextRunAt),
  index("media_jobs_owner_idx").on(t.ownerId, t.createdAt),
  index("media_jobs_shot_idx").on(t.shotId),
  index("media_jobs_scene_idx").on(t.sceneId),
  check("media_jobs_op", sql`${t.op} in ('check', 'trim', 'mix_lines', 'assemble', 'render_final', 'analyze', 'render_timeline', 'clean_audio')`),
  check("media_jobs_finished", sql`(${t.status} in ('completed', 'failed', 'canceled')) = (${t.finishedAt} is not null)`),
  check("media_jobs_output", sql`${t.outputAssetVersionId} is null or ${t.status} = 'completed'`),
  check("media_jobs_attempts", sql`${t.attemptCount} between 0 and 10 and ${t.maxAttempts} between 1 and 10`),
]);

/** Historique des tâches média : écrit par la base à chaque changement d'état (ajout seul). */
export const mediaJobEvents = pgTable("media_job_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  jobId: uuid("job_id").notNull().references(() => mediaJobs.id, { onDelete: "restrict" }),
  fromStatus: mediaJobStatus("from_status"),
  toStatus: mediaJobStatus("to_status").notNull(),
  actor: text("actor").notNull(),
  note: text("note"),
  at: ts("at").notNull().defaultNow(),
}, (t) => [index("media_job_events_job_idx").on(t.jobId, t.at)]);

// ============================================================================================================
// Phase 4.10 — graphe de production (scène → plans → étapes dépendantes)
// ============================================================================================================

export const productionStatus = pgEnum("production_status", ["draft", "running", "paused", "completed", "canceled"]);
export const productionTaskStatus = pgEnum("production_task_status", [
  "blocked", "needs_input", "queued", "running", "awaiting_validation", "validated", "failed", "canceled",
]);
export const productionResultStatus = pgEnum("production_result_status", ["candidate", "active", "replaced", "rejected"]);

/**
 * Production d'une scène : plan de tâches calculé, présenté, CONFIRMÉ par l'utilisateur, puis exécuté.
 * Le plan (liste des étapes et dépendances) est figé à la confirmation.
 */
export const productions = pgTable("productions", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  sceneId: uuid("scene_id").notNull().references(() => scenes.id, { onDelete: "restrict" }),
  title: text("title").notNull(),
  status: productionStatus("status").notNull().default("draft"),
  /** Format de sortie et options (format, résolution, i/s, codec, sous-titres). */
  settings: jsonb("settings").notNull(),
  /** Avertissements du plan au moment de la confirmation (ressources manquantes, etc.). */
  planWarnings: jsonb("plan_warnings").notNull().default([]),
  confirmedAt: ts("confirmed_at"),
  completedAt: ts("completed_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  index("productions_scene_idx").on(t.sceneId),
  index("productions_owner_idx").on(t.ownerId, t.createdAt),
  index("productions_running_idx").on(t.status),
  check("productions_confirmed", sql`${t.status} = 'draft' or ${t.confirmedAt} is not null`),
  check("productions_completed", sql`(${t.status} = 'completed') = (${t.completedAt} is not null)`),
]);

/** Étape du graphe : par plan (vidéo, voix, lip sync, pose des voix) ou par scène (assemblage, rendu). */
export const productionTasks = pgTable("production_tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  productionId: uuid("production_id").notNull().references(() => productions.id, { onDelete: "restrict" }),
  shotId: uuid("shot_id").references(() => shots.id, { onDelete: "restrict" }),
  beatId: uuid("beat_id"),
  key: text("key").notNull(),
  kind: text("kind").notNull(),
  label: text("label").notNull(),
  position: integer("position").notNull(),
  dependsOn: jsonb("depends_on").notNull().default([]),
  status: productionTaskStatus("status").notNull().default("blocked"),
  /** Un résultat doit être validé par l'utilisateur avant de servir aux étapes suivantes. */
  requiresValidation: boolean("requires_validation").notNull().default(true),
  /** Le résultat actif d'une étape amont a changé : cette étape doit être refaite. */
  stale: boolean("stale").notNull().default(false),
  mediaJobId: uuid("media_job_id").references(() => mediaJobs.id, { onDelete: "restrict" }),
  attempts: integer("attempts").notNull().default(0),
  lastErrorCode: text("last_error_code"),
  lastErrorMessage: text("last_error_message"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("production_tasks_key_uq").on(t.productionId, t.key),
  index("production_tasks_status_idx").on(t.status),
  check("production_tasks_kind", sql`${t.kind} in ('video', 'voice', 'lipsync', 'mix', 'scene_assembly', 'render')`),
  check("production_tasks_attempts", sql`${t.attempts} between 0 and 20`),
]);

/** Résultats successifs d'une étape : un seul ACTIF ; les précédents restent (remplacés / rejetés). */
export const productionResults = pgTable("production_results", {
  id: uuid("id").primaryKey().defaultRandom(),
  taskId: uuid("task_id").notNull().references(() => productionTasks.id, { onDelete: "restrict" }),
  version: integer("version").notNull(),
  assetVersionId: uuid("asset_version_id").references(() => assetVersions.id, { onDelete: "restrict" }),
  data: jsonb("data"),
  origin: text("origin").notNull(),
  mediaJobId: uuid("media_job_id").references(() => mediaJobs.id, { onDelete: "restrict" }),
  status: productionResultStatus("status").notNull().default("candidate"),
  note: text("note"),
  decidedAt: ts("decided_at"),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("production_results_uq").on(t.taskId, t.version),
  uniqueIndex("production_results_one_active").on(t.taskId).where(sql`${t.status} = 'active'`),
  check("production_results_origin", sql`${t.origin} in ('provided', 'line_audio', 'media_job', 'lipsync_track')`),
  check("production_results_payload", sql`${t.assetVersionId} is not null or ${t.data} is not null`),
]);

/** Historique de la production (ajout seul) : changements d'état des étapes, décisions, confirmations. */
export const productionEvents = pgTable("production_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  productionId: uuid("production_id").notNull().references(() => productions.id, { onDelete: "restrict" }),
  taskId: uuid("task_id").references(() => productionTasks.id, { onDelete: "restrict" }),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  actor: text("actor").notNull(),
  note: text("note"),
  at: ts("at").notNull().defaultNow(),
}, (t) => [index("production_events_prod_idx").on(t.productionId, t.at)]);

// ============================================================================================================
// Phase 4.11 — contrôle de cohérence (jeu de référence et seuils par série)
// ============================================================================================================

/** Profil de cohérence d'une série (projet) : images de référence et seuils. Versionné à chaque modification. */
export const coherenceProfiles = pgTable("coherence_profiles", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  version: integer("version").notNull().default(1),
  thresholds: jsonb("thresholds").notNull(),
  /** Versions de l'Asset Vault (images ou vidéos) qui forment le jeu de référence. */
  referenceVersionIds: jsonb("reference_version_ids").notNull(),
  /** Contrôler automatiquement chaque vidéo fournie à la production. */
  autoCheck: boolean("auto_check").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex("coherence_profiles_project_uq").on(t.projectId),
  check("coherence_profiles_version", sql`${t.version} >= 1`),
]);

// ============================================================================================================
// Phase 7 — Final Cut (timelines, révisions, exports)
// ============================================================================================================

/** Timeline de montage : contenu complet en JSON (validé par `timelineDataSchema`), révision incrémentée à chaque enregistrement. */
export const timelines = pgTable("timelines", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  productionId: uuid("production_id").references(() => productions.id, { onDelete: "restrict" }),
  title: text("title").notNull(),
  revision: integer("revision").notNull().default(1),
  data: jsonb("data").notNull(),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  index("timelines_owner_idx").on(t.ownerId, t.updatedAt),
  index("timelines_project_idx").on(t.projectId),
  check("timelines_revision", sql`${t.revision} >= 1`),
  check("timelines_title", sql`char_length(${t.title}) between 1 and 200`),
]);

/** Chaque révision enregistrée est conservée (ajout seul) : rien n'est écrasé silencieusement. */
export const timelineRevisions = pgTable("timeline_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  timelineId: uuid("timeline_id").notNull().references(() => timelines.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull(),
  title: text("title").notNull(),
  data: jsonb("data").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("timeline_revisions_uq").on(t.timelineId, t.revision)]);

/** Exports (aperçu rapide ou rendu final) d'une révision précise. */
export const timelineExports = pgTable("timeline_exports", {
  id: uuid("id").primaryKey().defaultRandom(),
  timelineId: uuid("timeline_id").notNull().references(() => timelines.id, { onDelete: "restrict" }),
  revision: integer("revision").notNull(),
  preview: boolean("preview").notNull(),
  mediaJobId: uuid("media_job_id").notNull().references(() => mediaJobs.id, { onDelete: "restrict" }),
  createdAt: createdAt(),
}, (t) => [index("timeline_exports_tl_idx").on(t.timelineId, t.createdAt), uniqueIndex("timeline_exports_job_uq").on(t.mediaJobId)]);

// ============================================================================================================
// Phase 2b — Asset Vault : tags, collections (les favoris, la catégorie et la licence existent déjà sur `assets`)
// ============================================================================================================

export const assetTags = pgTable("asset_tags", {
  assetId: uuid("asset_id").notNull().references(() => assets.id, { onDelete: "restrict" }),
  tag: text("tag").notNull(),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  primaryKey({ columns: [t.assetId, t.tag] }),
  index("asset_tags_tag_idx").on(t.tag),
  check("asset_tags_format", sql`${t.tag} ~ '^[a-z0-9àâäçéèêëîïôöùûüÿœæ _-]{1,40}$'`),
]);

export const collections = pgTable("collections", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  description: text("description"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  index("collections_owner_idx").on(t.ownerId),
  check("collections_name", sql`char_length(${t.name}) between 1 and 100`),
]);

export const collectionItems = pgTable("collection_items", {
  collectionId: uuid("collection_id").notNull().references(() => collections.id, { onDelete: "restrict" }),
  assetId: uuid("asset_id").notNull().references(() => assets.id, { onDelete: "restrict" }),
  addedAt: ts("added_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.collectionId, t.assetId] }), index("collection_items_asset_idx").on(t.assetId)]);
