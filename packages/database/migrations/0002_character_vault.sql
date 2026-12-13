CREATE TYPE "public"."outfit_category" AS ENUM('main', 'alternative', 'seasonal');--> statement-breakpoint
CREATE TYPE "public"."reference_kind" AS ENUM('portrait', 'front', 'profile', 'back', 'full_body', 'pose', 'proportions', 'outfit', 'expression', 'other');--> statement-breakpoint
CREATE TYPE "public"."reference_status" AS ENUM('draft', 'validated', 'rejected');--> statement-breakpoint
CREATE TABLE "character_expressions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_outfits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" "outfit_category" DEFAULT 'main' NOT NULL,
	"description" text,
	"shoes" text,
	"accessories" text,
	"season" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_projects" (
	"character_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "character_projects_character_id_project_id_pk" PRIMARY KEY("character_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "character_reference_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"asset_version_id" uuid NOT NULL,
	"status" "reference_status" DEFAULT 'draft' NOT NULL,
	"note" text,
	"validated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"kind" "reference_kind" NOT NULL,
	"label" text,
	"outfit_id" uuid,
	"expression_id" uuid,
	"is_priority" boolean DEFAULT false NOT NULL,
	"current_version_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "character_references_one_parent" CHECK (num_nonnulls("character_references"."outfit_id", "character_references"."expression_id") <= 1),
	CONSTRAINT "character_references_outfit_kind" CHECK (("character_references"."outfit_id" is null) = ("character_references"."kind" <> 'outfit')),
	CONSTRAINT "character_references_expression_kind" CHECK (("character_references"."expression_id" is null) = ("character_references"."kind" <> 'expression'))
);
--> statement-breakpoint
CREATE TABLE "character_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_voices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"name" text NOT NULL,
	"provider" text,
	"provider_voice_id" text,
	"speed" real,
	"tone" text,
	"pronunciation" text,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sample_asset_version_id" uuid,
	"is_primary" boolean DEFAULT false NOT NULL,
	"is_cloned" boolean DEFAULT false NOT NULL,
	"consent_confirmed" boolean DEFAULT false NOT NULL,
	"consent_note" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "character_voices_clone_consent" CHECK (not "character_voices"."is_cloned" or "character_voices"."consent_confirmed")
);
--> statement-breakpoint
CREATE TABLE "characters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"nickname" text,
	"description" text,
	"fictional_age" text,
	"personality" text,
	"temperament" text,
	"speech_style" text,
	"accent" text,
	"language" text,
	"visual_traits" text,
	"identity_prompt" text,
	"never_change" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allowed_variations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "episode_characters" (
	"episode_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"role" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "episode_characters_episode_id_character_id_pk" PRIMARY KEY("episode_id","character_id")
);
--> statement-breakpoint
CREATE TABLE "episodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"season_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"synopsis" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seasons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "character_expressions" ADD CONSTRAINT "character_expressions_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_outfits" ADD CONSTRAINT "character_outfits_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_projects" ADD CONSTRAINT "character_projects_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_projects" ADD CONSTRAINT "character_projects_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_reference_versions" ADD CONSTRAINT "character_reference_versions_reference_id_character_references_id_fk" FOREIGN KEY ("reference_id") REFERENCES "public"."character_references"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_reference_versions" ADD CONSTRAINT "character_reference_versions_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_references" ADD CONSTRAINT "character_references_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_references" ADD CONSTRAINT "character_references_outfit_id_character_outfits_id_fk" FOREIGN KEY ("outfit_id") REFERENCES "public"."character_outfits"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_references" ADD CONSTRAINT "character_references_expression_id_character_expressions_id_fk" FOREIGN KEY ("expression_id") REFERENCES "public"."character_expressions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_references" ADD CONSTRAINT "character_references_current_version_id_character_reference_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."character_reference_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_revisions" ADD CONSTRAINT "character_revisions_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_revisions" ADD CONSTRAINT "character_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_voices" ADD CONSTRAINT "character_voices_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_voices" ADD CONSTRAINT "character_voices_sample_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("sample_asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episode_characters" ADD CONSTRAINT "episode_characters_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episode_characters" ADD CONSTRAINT "episode_characters_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episodes" ADD CONSTRAINT "episodes_season_id_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."seasons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seasons" ADD CONSTRAINT "seasons_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "character_expressions_char_idx" ON "character_expressions" USING btree ("character_id");--> statement-breakpoint
CREATE INDEX "character_outfits_char_idx" ON "character_outfits" USING btree ("character_id");--> statement-breakpoint
CREATE INDEX "character_projects_project_idx" ON "character_projects" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "character_reference_versions_uq" ON "character_reference_versions" USING btree ("reference_id","version");--> statement-breakpoint
CREATE INDEX "character_reference_versions_asset_idx" ON "character_reference_versions" USING btree ("asset_version_id");--> statement-breakpoint
CREATE INDEX "character_references_char_idx" ON "character_references" USING btree ("character_id");--> statement-breakpoint
CREATE UNIQUE INDEX "character_revisions_uq" ON "character_revisions" USING btree ("character_id","revision");--> statement-breakpoint
CREATE INDEX "character_voices_char_idx" ON "character_voices" USING btree ("character_id");--> statement-breakpoint
CREATE UNIQUE INDEX "character_voices_one_primary" ON "character_voices" USING btree ("character_id") WHERE "character_voices"."is_primary" and "character_voices"."archived_at" is null;--> statement-breakpoint
CREATE INDEX "characters_owner_idx" ON "characters" USING btree ("owner_id","archived_at");--> statement-breakpoint
CREATE INDEX "episode_characters_char_idx" ON "episode_characters" USING btree ("character_id");--> statement-breakpoint
CREATE UNIQUE INDEX "episodes_season_number_uq" ON "episodes" USING btree ("season_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "seasons_project_number_uq" ON "seasons" USING btree ("project_id","number");