-- Ordre ajusté : les index uniques (id, parent) sont créés AVANT les clés étrangères composées qui les utilisent.
CREATE TYPE "public"."environment_category" AS ENUM('neighborhood', 'street', 'restaurant', 'shop', 'apartment', 'house', 'office', 'vehicle', 'interior', 'exterior', 'other');
--> statement-breakpoint
CREATE TYPE "public"."environment_reference_kind" AS ENUM('establishing', 'detail', 'variant', 'angle', 'prop', 'lighting', 'mood', 'other');
--> statement-breakpoint
CREATE TYPE "public"."prop_category" AS ENUM('furniture', 'object', 'decor', 'vehicle', 'signage', 'other');
--> statement-breakpoint
CREATE TYPE "public"."shot_type" AS ENUM('wide', 'medium', 'close', 'high_angle', 'low_angle', 'pov', 'aerial', 'other');
--> statement-breakpoint
CREATE TYPE "public"."time_of_day" AS ENUM('dawn', 'day', 'golden_hour', 'dusk', 'night', 'any');
--> statement-breakpoint
CREATE TYPE "public"."weather" AS ENUM('clear', 'cloudy', 'rain', 'storm', 'snow', 'fog', 'wind', 'any');
--> statement-breakpoint
CREATE TABLE "environment_camera_angles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment_id" uuid NOT NULL,
	"name" text NOT NULL,
	"shot_type" "shot_type" DEFAULT 'other' NOT NULL,
	"description" text,
	"camera_position" text,
	"lens" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "environment_projects" (
	"environment_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "environment_projects_environment_id_project_id_pk" PRIMARY KEY("environment_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "environment_props" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" "prop_category" DEFAULT 'object' NOT NULL,
	"description" text,
	"placement" text,
	"is_fixed" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "environment_reference_versions" (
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
CREATE TABLE "environment_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment_id" uuid NOT NULL,
	"kind" "environment_reference_kind" NOT NULL,
	"label" text,
	"variant_id" uuid,
	"angle_id" uuid,
	"prop_id" uuid,
	"is_priority" boolean DEFAULT false NOT NULL,
	"current_version_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "environment_references_variant_kind" CHECK (("environment_references"."variant_id" is null) = ("environment_references"."kind" <> 'variant')),
	CONSTRAINT "environment_references_angle_kind" CHECK (("environment_references"."angle_id" is null) = ("environment_references"."kind" <> 'angle')),
	CONSTRAINT "environment_references_prop_kind" CHECK (("environment_references"."prop_id" is null) = ("environment_references"."kind" <> 'prop'))
);
--> statement-breakpoint
CREATE TABLE "environment_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "environment_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment_id" uuid NOT NULL,
	"name" text NOT NULL,
	"time_of_day" time_of_day DEFAULT 'any' NOT NULL,
	"weather" "weather" DEFAULT 'any' NOT NULL,
	"season" text,
	"lighting" text,
	"mood" text,
	"prompt_addition" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "environments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" "environment_category" DEFAULT 'other' NOT NULL,
	"description" text,
	"location" text,
	"palette" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"lighting" text,
	"mood" text,
	"identity_prompt" text,
	"never_change" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allowed_variations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "episode_environments" (
	"episode_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"default_variant_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "episode_environments_episode_id_environment_id_pk" PRIMARY KEY("episode_id","environment_id")
);
--> statement-breakpoint
CREATE TABLE "scene_characters" (
	"scene_id" uuid NOT NULL,
	"episode_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scene_characters_scene_id_character_id_pk" PRIMARY KEY("scene_id","character_id")
);
--> statement-breakpoint
CREATE TABLE "scene_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"character_reference_id" uuid,
	"environment_reference_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scene_references_exactly_one" CHECK (num_nonnulls("scene_references"."character_reference_id", "scene_references"."environment_reference_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "scenes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sequence_id" uuid NOT NULL,
	"episode_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"environment_id" uuid,
	"environment_variant_id" uuid,
	"camera_angle_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scenes_variant_needs_environment" CHECK ("scenes"."environment_variant_id" is null or "scenes"."environment_id" is not null),
	CONSTRAINT "scenes_angle_needs_environment" CHECK ("scenes"."camera_angle_id" is null or "scenes"."environment_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "sequences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"episode_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "environment_angles_id_env_uq" ON "environment_camera_angles" USING btree ("id","environment_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "environment_props_id_env_uq" ON "environment_props" USING btree ("id","environment_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "environment_reference_versions_uq" ON "environment_reference_versions" USING btree ("reference_id","version");
--> statement-breakpoint
CREATE UNIQUE INDEX "environment_reference_versions_id_ref_uq" ON "environment_reference_versions" USING btree ("id","reference_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "environment_references_id_env_uq" ON "environment_references" USING btree ("id","environment_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "environment_revisions_uq" ON "environment_revisions" USING btree ("environment_id","revision");
--> statement-breakpoint
CREATE UNIQUE INDEX "environment_variants_id_env_uq" ON "environment_variants" USING btree ("id","environment_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "environment_variants_one_default" ON "environment_variants" USING btree ("environment_id") WHERE "environment_variants"."is_default" and "environment_variants"."archived_at" is null;
--> statement-breakpoint
CREATE UNIQUE INDEX "scene_references_char_uq" ON "scene_references" USING btree ("scene_id","character_reference_id") WHERE "scene_references"."character_reference_id" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "scene_references_env_uq" ON "scene_references" USING btree ("scene_id","environment_reference_id") WHERE "scene_references"."environment_reference_id" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "scenes_id_episode_uq" ON "scenes" USING btree ("id","episode_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "sequences_id_episode_uq" ON "sequences" USING btree ("id","episode_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "character_expressions_id_char_uq" ON "character_expressions" USING btree ("id","character_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "character_outfits_id_char_uq" ON "character_outfits" USING btree ("id","character_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "character_reference_versions_id_ref_uq" ON "character_reference_versions" USING btree ("id","reference_id");
--> statement-breakpoint
ALTER TABLE "environment_camera_angles" ADD CONSTRAINT "environment_camera_angles_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_projects" ADD CONSTRAINT "environment_projects_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_projects" ADD CONSTRAINT "environment_projects_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_props" ADD CONSTRAINT "environment_props_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_reference_versions" ADD CONSTRAINT "environment_reference_versions_reference_id_environment_references_id_fk" FOREIGN KEY ("reference_id") REFERENCES "public"."environment_references"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_reference_versions" ADD CONSTRAINT "environment_reference_versions_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_references" ADD CONSTRAINT "environment_references_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_references" ADD CONSTRAINT "environment_references_variant_fk" FOREIGN KEY ("variant_id","environment_id") REFERENCES "public"."environment_variants"("id","environment_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_references" ADD CONSTRAINT "environment_references_angle_fk" FOREIGN KEY ("angle_id","environment_id") REFERENCES "public"."environment_camera_angles"("id","environment_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_references" ADD CONSTRAINT "environment_references_prop_fk" FOREIGN KEY ("prop_id","environment_id") REFERENCES "public"."environment_props"("id","environment_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_references" ADD CONSTRAINT "environment_references_current_fk" FOREIGN KEY ("current_version_id","id") REFERENCES "public"."environment_reference_versions"("id","reference_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_revisions" ADD CONSTRAINT "environment_revisions_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_revisions" ADD CONSTRAINT "environment_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environment_variants" ADD CONSTRAINT "environment_variants_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "episode_environments" ADD CONSTRAINT "episode_environments_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "episode_environments" ADD CONSTRAINT "episode_environments_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "episode_environments" ADD CONSTRAINT "episode_environments_variant_fk" FOREIGN KEY ("default_variant_id","environment_id") REFERENCES "public"."environment_variants"("id","environment_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scene_characters" ADD CONSTRAINT "scene_characters_scene_fk" FOREIGN KEY ("scene_id","episode_id") REFERENCES "public"."scenes"("id","episode_id") ON DELETE restrict ON UPDATE cascade;
--> statement-breakpoint
ALTER TABLE "scene_characters" ADD CONSTRAINT "scene_characters_cast_fk" FOREIGN KEY ("episode_id","character_id") REFERENCES "public"."episode_characters"("episode_id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scene_references" ADD CONSTRAINT "scene_references_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scene_references" ADD CONSTRAINT "scene_references_character_reference_id_character_references_id_fk" FOREIGN KEY ("character_reference_id") REFERENCES "public"."character_references"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scene_references" ADD CONSTRAINT "scene_references_environment_reference_id_environment_references_id_fk" FOREIGN KEY ("environment_reference_id") REFERENCES "public"."environment_references"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_sequence_fk" FOREIGN KEY ("sequence_id","episode_id") REFERENCES "public"."sequences"("id","episode_id") ON DELETE restrict ON UPDATE cascade;
--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_episode_environment_fk" FOREIGN KEY ("episode_id","environment_id") REFERENCES "public"."episode_environments"("episode_id","environment_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_variant_fk" FOREIGN KEY ("environment_variant_id","environment_id") REFERENCES "public"."environment_variants"("id","environment_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_angle_fk" FOREIGN KEY ("camera_angle_id","environment_id") REFERENCES "public"."environment_camera_angles"("id","environment_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sequences" ADD CONSTRAINT "sequences_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "character_references" ADD CONSTRAINT "character_references_outfit_same_char_fk" FOREIGN KEY ("outfit_id","character_id") REFERENCES "public"."character_outfits"("id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "character_references" ADD CONSTRAINT "character_references_expression_same_char_fk" FOREIGN KEY ("expression_id","character_id") REFERENCES "public"."character_expressions"("id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "character_references" ADD CONSTRAINT "character_references_current_same_ref_fk" FOREIGN KEY ("current_version_id","id") REFERENCES "public"."character_reference_versions"("id","reference_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "environment_projects_project_idx" ON "environment_projects" USING btree ("project_id");
--> statement-breakpoint
CREATE INDEX "environment_reference_versions_asset_idx" ON "environment_reference_versions" USING btree ("asset_version_id");
--> statement-breakpoint
CREATE INDEX "environment_references_env_idx" ON "environment_references" USING btree ("environment_id");
--> statement-breakpoint
CREATE INDEX "environments_owner_idx" ON "environments" USING btree ("owner_id","archived_at");
--> statement-breakpoint
CREATE INDEX "scenes_sequence_idx" ON "scenes" USING btree ("sequence_id","position");
--> statement-breakpoint
CREATE INDEX "scenes_environment_idx" ON "scenes" USING btree ("environment_id");
--> statement-breakpoint
CREATE INDEX "sequences_episode_idx" ON "sequences" USING btree ("episode_id","position");
