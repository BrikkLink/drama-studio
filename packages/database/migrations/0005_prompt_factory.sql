-- Migration 0005 (phase 4.2, Prompt Factory) : uniquement des AJOUTS (1 type, 2 tables). Aucune table existante modifiée.
-- Ordre ajusté : les index uniques (dont (id, template_id)) sont créés AVANT la clé étrangère composée qui les utilise.
CREATE TYPE "public"."prompt_category" AS ENUM('portrait', 'full_body', 'expression', 'outfit', 'environment', 'object', 'poster', 'cinematic_shot', 'character_animation', 'camera_move', 'dialogue_scene', 'walk', 'run', 'reaction', 'interaction', 'transition', 'ambience_shot', 'voice', 'dialogue', 'ambience', 'sound_effect', 'music', 'narration');
--> statement-breakpoint
CREATE TABLE "prompt_template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"body" text NOT NULL,
	"variables" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"compatible_models" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "reference_status" DEFAULT 'draft' NOT NULL,
	"note" text,
	"validated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_template_versions_version_pos" CHECK ("prompt_template_versions"."version" > 0),
	CONSTRAINT "prompt_template_versions_body_len" CHECK (char_length("prompt_template_versions"."body") between 1 and 20000),
	CONSTRAINT "prompt_template_versions_json_shapes" CHECK (jsonb_typeof("prompt_template_versions"."variables") = 'array' and jsonb_typeof("prompt_template_versions"."params") = 'object' and jsonb_typeof("prompt_template_versions"."compatible_models") = 'array'),
	CONSTRAINT "prompt_template_versions_validated_at" CHECK (("prompt_template_versions"."status" = 'validated') = ("prompt_template_versions"."validated_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "prompt_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"category" "prompt_category" NOT NULL,
	"output_kind" "generation_kind" NOT NULL,
	"current_version_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_templates_name_len" CHECK (char_length("prompt_templates"."name") between 1 and 200),
	CONSTRAINT "prompt_templates_category_kind" CHECK (("prompt_templates"."output_kind" = 'image' and "prompt_templates"."category" in ('portrait','full_body','expression','outfit','environment','object','poster','cinematic_shot'))
    or ("prompt_templates"."output_kind" = 'video' and "prompt_templates"."category" in ('character_animation','camera_move','dialogue_scene','walk','run','reaction','interaction','transition','ambience_shot'))
    or ("prompt_templates"."output_kind" = 'voice' and "prompt_templates"."category" in ('voice','dialogue','ambience','sound_effect','music','narration')))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_template_versions_uq" ON "prompt_template_versions" USING btree ("template_id","version");
--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_template_versions_id_template_uq" ON "prompt_template_versions" USING btree ("id","template_id");
--> statement-breakpoint
CREATE INDEX "prompt_templates_owner_idx" ON "prompt_templates" USING btree ("owner_id","archived_at","updated_at");
--> statement-breakpoint
ALTER TABLE "prompt_template_versions" ADD CONSTRAINT "prompt_template_versions_template_id_prompt_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."prompt_templates"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prompt_templates" ADD CONSTRAINT "prompt_templates_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prompt_templates" ADD CONSTRAINT "prompt_templates_current_version_id_prompt_template_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."prompt_template_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "prompt_templates" ADD CONSTRAINT "prompt_templates_current_same_template_fk" FOREIGN KEY ("current_version_id","id") REFERENCES "public"."prompt_template_versions"("id","template_id") ON DELETE restrict ON UPDATE no action;
