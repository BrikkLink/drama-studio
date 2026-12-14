-- 0011 — Phase 4.7 : mise en scène (bible artistique de série, plans, temps de jeu, répliques, continuité, historique).
-- Ajouts seuls : 11 types, 7 tables, 1 colonne NULL (generation_requests.shot_id), 1 index unique sur une table
-- existante (character_voice_versions (id, character_id)), clés étrangères et déclencheurs. Aucune donnée existante modifiée.
-- Ordre : types, tables, colonne, index (uniques compris) AVANT les clés étrangères qui s'y appuient.
CREATE TYPE "public"."art_style_family" AS ENUM('3d_toon', 'stylized_2_5d', '2d_animation', 'anime', 'realistic', 'stop_motion', 'other');
--> statement-breakpoint
CREATE TYPE "public"."beat_kind" AS ENUM('action', 'reaction', 'gesture', 'look', 'expression', 'movement', 'line', 'pause', 'camera');
--> statement-breakpoint
CREATE TYPE "public"."beat_timing" AS ENUM('after_previous', 'with_previous');
--> statement-breakpoint
CREATE TYPE "public"."body_region" AS ENUM('face', 'eyes', 'mouth', 'head', 'hands', 'upper_body', 'full_body');
--> statement-breakpoint
CREATE TYPE "public"."camera_height" AS ENUM('eye_level', 'high', 'low', 'birds_eye', 'worms_eye', 'dutch');
--> statement-breakpoint
CREATE TYPE "public"."camera_movement" AS ENUM('static', 'pan', 'tilt', 'dolly_in', 'dolly_out', 'truck', 'crane', 'handheld', 'orbit', 'zoom_in', 'zoom_out', 'tracking');
--> statement-breakpoint
CREATE TYPE "public"."lip_sync_mode" AS ENUM('on_screen', 'off_screen', 'voice_over');
--> statement-breakpoint
CREATE TYPE "public"."screen_position" AS ENUM('left', 'center_left', 'center', 'center_right', 'right', 'background', 'off_screen');
--> statement-breakpoint
CREATE TYPE "public"."shot_size" AS ENUM('extreme_wide', 'wide', 'full', 'medium_wide', 'medium', 'medium_close', 'close', 'extreme_close', 'insert', 'over_shoulder', 'two_shot', 'pov');
--> statement-breakpoint
CREATE TYPE "public"."shot_status" AS ENUM('draft', 'ready', 'locked');
--> statement-breakpoint
CREATE TYPE "public"."shot_transition" AS ENUM('cut', 'fade', 'dissolve', 'match_cut', 'whip_pan');
--> statement-breakpoint
CREATE TABLE "art_direction_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"asset_version_id" uuid NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "art_direction_references_note" CHECK ("art_direction_references"."note" is null or char_length("art_direction_references"."note") <= 300)
);
--> statement-breakpoint
CREATE TABLE "art_direction_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"art_direction_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" "reference_status" DEFAULT 'draft' NOT NULL,
	"style_family" "art_style_family" NOT NULL,
	"style_prompt" text NOT NULL,
	"rendering" text,
	"palette" text,
	"lighting" text,
	"camera_language" text,
	"character_design" text,
	"environment_design" text,
	"forbidden" text,
	"aspect_ratio" text DEFAULT '9:16' NOT NULL,
	"based_on_version_id" uuid,
	"note" text,
	"validated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "art_direction_versions_version" CHECK ("art_direction_versions"."version" >= 1),
	CONSTRAINT "art_direction_versions_validated_at" CHECK (("art_direction_versions"."status" = 'validated') = ("art_direction_versions"."validated_at" is not null)),
	CONSTRAINT "art_direction_versions_aspect" CHECK ("art_direction_versions"."aspect_ratio" ~ '^[0-9]{1,2}:[0-9]{1,2}$'),
	CONSTRAINT "art_direction_versions_lengths" CHECK (char_length("art_direction_versions"."style_prompt") between 1 and 4000
    and coalesce(char_length("art_direction_versions"."rendering"), 0) <= 2000 and coalesce(char_length("art_direction_versions"."palette"), 0) <= 2000
    and coalesce(char_length("art_direction_versions"."lighting"), 0) <= 2000 and coalesce(char_length("art_direction_versions"."camera_language"), 0) <= 2000
    and coalesce(char_length("art_direction_versions"."character_design"), 0) <= 2000 and coalesce(char_length("art_direction_versions"."environment_design"), 0) <= 2000
    and coalesce(char_length("art_direction_versions"."forbidden"), 0) <= 2000 and coalesce(char_length("art_direction_versions"."note"), 0) <= 500)
);
--> statement-breakpoint
CREATE TABLE "art_directions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"current_version_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "art_directions_name" CHECK (char_length("art_directions"."name") between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "dialogue_lines" (
	"beat_id" uuid PRIMARY KEY NOT NULL,
	"shot_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"text" text NOT NULL,
	"delivery" text,
	"pronunciation" text,
	"language" text,
	"voice_version_id" uuid,
	"lip_sync" "lip_sync_mode" DEFAULT 'on_screen' NOT NULL,
	"measured_duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dialogue_lines_text" CHECK (char_length("dialogue_lines"."text") between 1 and 2000),
	CONSTRAINT "dialogue_lines_language" CHECK ("dialogue_lines"."language" is null or "dialogue_lines"."language" ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
	CONSTRAINT "dialogue_lines_lengths" CHECK (coalesce(char_length("dialogue_lines"."delivery"), 0) <= 500 and coalesce(char_length("dialogue_lines"."pronunciation"), 0) <= 500),
	CONSTRAINT "dialogue_lines_measured" CHECK ("dialogue_lines"."measured_duration_ms" is null or "dialogue_lines"."measured_duration_ms" between 100 and 120000)
);
--> statement-breakpoint
CREATE TABLE "shot_beats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shot_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" "beat_kind" NOT NULL,
	"timing" "beat_timing" DEFAULT 'after_previous' NOT NULL,
	"character_id" uuid,
	"target_character_id" uuid,
	"expression_id" uuid,
	"body_region" "body_region",
	"description" text,
	"intention" text,
	"intensity" integer,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shot_beats_character_rule" CHECK (case when "shot_beats"."kind" in ('pause', 'camera') then "shot_beats"."character_id" is null else "shot_beats"."character_id" is not null end),
	CONSTRAINT "shot_beats_target_rule" CHECK ("shot_beats"."target_character_id" is null or ("shot_beats"."character_id" is not null and "shot_beats"."target_character_id" <> "shot_beats"."character_id")),
	CONSTRAINT "shot_beats_expression_rule" CHECK (("shot_beats"."kind" <> 'expression' or "shot_beats"."expression_id" is not null or "shot_beats"."description" is not null)),
	CONSTRAINT "shot_beats_intensity" CHECK ("shot_beats"."intensity" is null or "shot_beats"."intensity" between 1 and 5),
	CONSTRAINT "shot_beats_duration" CHECK ("shot_beats"."duration_ms" is null or "shot_beats"."duration_ms" between 100 and 60000),
	CONSTRAINT "shot_beats_lengths" CHECK (coalesce(char_length("shot_beats"."description"), 0) <= 2000 and coalesce(char_length("shot_beats"."intention"), 0) <= 1000)
);
--> statement-breakpoint
CREATE TABLE "shot_characters" (
	"shot_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"outfit_id" uuid,
	"expression_id" uuid,
	"screen_position" "screen_position" DEFAULT 'center' NOT NULL,
	"props" text,
	"marks" text,
	"continuity_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shot_characters_shot_id_character_id_pk" PRIMARY KEY("shot_id","character_id"),
	CONSTRAINT "shot_characters_lengths" CHECK (coalesce(char_length("shot_characters"."props"), 0) <= 500 and coalesce(char_length("shot_characters"."marks"), 0) <= 500 and coalesce(char_length("shot_characters"."continuity_note"), 0) <= 500)
);
--> statement-breakpoint
CREATE TABLE "shot_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shot_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"reason" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"episode_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"shot_size" "shot_size" DEFAULT 'medium' NOT NULL,
	"camera_movement" "camera_movement" DEFAULT 'static' NOT NULL,
	"camera_height" "camera_height" DEFAULT 'eye_level' NOT NULL,
	"camera_angle_id" uuid,
	"lens" text,
	"duration_ms" integer DEFAULT 4000 NOT NULL,
	"transition_in" "shot_transition" DEFAULT 'cut' NOT NULL,
	"time_of_day" time_of_day,
	"weather" "weather",
	"continuity_note" text,
	"status" "shot_status" DEFAULT 'draft' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"locked_art_direction_version_id" uuid,
	"locked_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shots_duration" CHECK ("shots"."duration_ms" between 500 and 120000),
	CONSTRAINT "shots_revision" CHECK ("shots"."revision" >= 1),
	CONSTRAINT "shots_locked" CHECK (("shots"."status" = 'locked') = ("shots"."locked_at" is not null and "shots"."locked_art_direction_version_id" is not null)),
	CONSTRAINT "shots_lengths" CHECK (char_length("shots"."title") between 1 and 200 and coalesce(char_length("shots"."description"), 0) <= 4000
    and coalesce(char_length("shots"."lens"), 0) <= 100 and coalesce(char_length("shots"."continuity_note"), 0) <= 1000)
);
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD COLUMN "shot_id" uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX "art_direction_references_uq" ON "art_direction_references" USING btree ("version_id","asset_version_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "art_direction_versions_uq" ON "art_direction_versions" USING btree ("art_direction_id","version");
--> statement-breakpoint
CREATE UNIQUE INDEX "art_direction_versions_id_ad_uq" ON "art_direction_versions" USING btree ("id","art_direction_id");
--> statement-breakpoint
CREATE INDEX "art_directions_project_idx" ON "art_directions" USING btree ("project_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "art_directions_one_primary" ON "art_directions" USING btree ("project_id") WHERE "art_directions"."is_primary" and "art_directions"."archived_at" is null;
--> statement-breakpoint
CREATE INDEX "dialogue_lines_shot_idx" ON "dialogue_lines" USING btree ("shot_id");
--> statement-breakpoint
CREATE INDEX "shot_beats_shot_idx" ON "shot_beats" USING btree ("shot_id","position");
--> statement-breakpoint
CREATE UNIQUE INDEX "shot_beats_id_shot_char_uq" ON "shot_beats" USING btree ("id","shot_id","character_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "shot_revisions_uq" ON "shot_revisions" USING btree ("shot_id","revision");
--> statement-breakpoint
CREATE INDEX "shots_scene_idx" ON "shots" USING btree ("scene_id","position");
--> statement-breakpoint
CREATE UNIQUE INDEX "shots_id_scene_uq" ON "shots" USING btree ("id","scene_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "character_voice_versions_id_char_uq" ON "character_voice_versions" USING btree ("id","character_id");
--> statement-breakpoint
CREATE INDEX "generation_requests_shot_idx" ON "generation_requests" USING btree ("shot_id");
--> statement-breakpoint
ALTER TABLE "art_direction_references" ADD CONSTRAINT "art_direction_references_version_id_art_direction_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."art_direction_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "art_direction_references" ADD CONSTRAINT "art_direction_references_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "art_direction_versions" ADD CONSTRAINT "art_direction_versions_art_direction_id_art_directions_id_fk" FOREIGN KEY ("art_direction_id") REFERENCES "public"."art_directions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "art_direction_versions" ADD CONSTRAINT "art_direction_versions_based_on_fk" FOREIGN KEY ("based_on_version_id","art_direction_id") REFERENCES "public"."art_direction_versions"("id","art_direction_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "art_directions" ADD CONSTRAINT "art_directions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "art_directions" ADD CONSTRAINT "art_directions_current_same_fk" FOREIGN KEY ("current_version_id","id") REFERENCES "public"."art_direction_versions"("id","art_direction_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD CONSTRAINT "dialogue_lines_beat_fk" FOREIGN KEY ("beat_id","shot_id","character_id") REFERENCES "public"."shot_beats"("id","shot_id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD CONSTRAINT "dialogue_lines_voice_same_char_fk" FOREIGN KEY ("voice_version_id","character_id") REFERENCES "public"."character_voice_versions"("id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_beats" ADD CONSTRAINT "shot_beats_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_beats" ADD CONSTRAINT "shot_beats_character_fk" FOREIGN KEY ("shot_id","character_id") REFERENCES "public"."shot_characters"("shot_id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_beats" ADD CONSTRAINT "shot_beats_target_fk" FOREIGN KEY ("shot_id","target_character_id") REFERENCES "public"."shot_characters"("shot_id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_beats" ADD CONSTRAINT "shot_beats_expression_fk" FOREIGN KEY ("expression_id","character_id") REFERENCES "public"."character_expressions"("id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_characters" ADD CONSTRAINT "shot_characters_shot_fk" FOREIGN KEY ("shot_id","scene_id") REFERENCES "public"."shots"("id","scene_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_characters" ADD CONSTRAINT "shot_characters_in_scene_fk" FOREIGN KEY ("scene_id","character_id") REFERENCES "public"."scene_characters"("scene_id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_characters" ADD CONSTRAINT "shot_characters_outfit_fk" FOREIGN KEY ("outfit_id","character_id") REFERENCES "public"."character_outfits"("id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_characters" ADD CONSTRAINT "shot_characters_expression_fk" FOREIGN KEY ("expression_id","character_id") REFERENCES "public"."character_expressions"("id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_revisions" ADD CONSTRAINT "shot_revisions_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shots" ADD CONSTRAINT "shots_camera_angle_id_environment_camera_angles_id_fk" FOREIGN KEY ("camera_angle_id") REFERENCES "public"."environment_camera_angles"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shots" ADD CONSTRAINT "shots_locked_art_direction_version_id_art_direction_versions_id_fk" FOREIGN KEY ("locked_art_direction_version_id") REFERENCES "public"."art_direction_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shots" ADD CONSTRAINT "shots_scene_fk" FOREIGN KEY ("scene_id","episode_id") REFERENCES "public"."scenes"("id","episode_id") ON DELETE restrict ON UPDATE cascade;
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_shot_same_scene_fk" FOREIGN KEY ("shot_id","scene_id") REFERENCES "public"."shots"("id","scene_id") ON DELETE restrict ON UPDATE no action;

--> statement-breakpoint
-- Déclencheurs écrits à la main.
-- 1) Version de bible : jamais supprimée ; validée ou rejetée, elle ne change plus ; en brouillon, son contenu est
--    modifiable mais jamais son rattachement, son numéro ni son origine.
CREATE FUNCTION art_direction_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'art_direction_versions : une version de bible ne se supprime jamais' USING ERRCODE = '23514', CONSTRAINT = 'art_direction_versions_frozen';
  END IF;
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'art_direction_versions : version de bible figée (créer une nouvelle version)' USING ERRCODE = '23514', CONSTRAINT = 'art_direction_versions_frozen';
  END IF;
  IF (NEW.art_direction_id, NEW.version, NEW.based_on_version_id, NEW.created_at) IS DISTINCT FROM (OLD.art_direction_id, OLD.version, OLD.based_on_version_id, OLD.created_at) THEN
    RAISE EXCEPTION 'art_direction_versions : rattachement et numéro immuables' USING ERRCODE = '23514', CONSTRAINT = 'art_direction_versions_frozen';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER art_direction_versions_guard BEFORE UPDATE OR DELETE ON art_direction_versions FOR EACH ROW EXECUTE FUNCTION art_direction_versions_guard();
--> statement-breakpoint
CREATE TRIGGER art_direction_versions_no_truncate BEFORE TRUNCATE ON art_direction_versions FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
-- 2) Bible : la version en service doit être VALIDÉE et ne peut pas redevenir vide.
CREATE FUNCTION art_directions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.current_version_id IS NOT NULL AND NEW.current_version_id IS DISTINCT FROM OLD.current_version_id THEN
    IF NOT EXISTS (SELECT 1 FROM art_direction_versions WHERE id = NEW.current_version_id AND art_direction_id = NEW.id AND status = 'validated') THEN
      RAISE EXCEPTION 'art_directions : la version en service doit être une version validée de cette bible' USING ERRCODE = '23514', CONSTRAINT = 'art_directions_current_validated';
    END IF;
  END IF;
  IF OLD.current_version_id IS NOT NULL AND NEW.current_version_id IS NULL THEN
    RAISE EXCEPTION 'art_directions : une bible validée ne peut pas perdre sa version en service' USING ERRCODE = '23514', CONSTRAINT = 'art_directions_current_validated';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER art_directions_guard BEFORE UPDATE ON art_directions FOR EACH ROW EXECUTE FUNCTION art_directions_guard();
--> statement-breakpoint
-- 3) Références de style : ajoutées ou retirées seulement tant que la version est en brouillon ; jamais modifiées.
CREATE FUNCTION art_direction_references_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE vid uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'art_direction_references : une référence de style ne se modifie pas' USING ERRCODE = '23514', CONSTRAINT = 'art_direction_references_frozen';
  END IF;
  vid := CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END;
  IF NOT EXISTS (SELECT 1 FROM art_direction_versions WHERE id = vid AND status = 'draft') THEN
    RAISE EXCEPTION 'art_direction_references : version de bible figée' USING ERRCODE = '23514', CONSTRAINT = 'art_direction_references_frozen';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
--> statement-breakpoint
CREATE TRIGGER art_direction_references_guard BEFORE INSERT OR UPDATE OR DELETE ON art_direction_references FOR EACH ROW EXECUTE FUNCTION art_direction_references_guard();
--> statement-breakpoint
CREATE TRIGGER art_direction_references_no_truncate BEFORE TRUNCATE ON art_direction_references FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
-- 4) Plan verrouillé : sa mise en scène (caméra, durée, continuité, bible figée) ne change plus tant qu'il est
--    verrouillé ; seuls la position, l'archivage et le déverrouillage explicite (retour en brouillon) sont permis.
--    Le verrou exige une version de bible VALIDÉE.
CREATE FUNCTION shots_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'locked' AND NEW.locked_art_direction_version_id IS DISTINCT FROM OLD.locked_art_direction_version_id THEN
    IF NOT EXISTS (SELECT 1 FROM art_direction_versions WHERE id = NEW.locked_art_direction_version_id AND status = 'validated') THEN
      RAISE EXCEPTION 'shots : un plan se verrouille sur une version de bible validée' USING ERRCODE = '23514', CONSTRAINT = 'shots_lock_validated';
    END IF;
  END IF;
  IF OLD.status = 'locked' AND NEW.status = 'locked' AND
     (NEW.scene_id, NEW.episode_id, NEW.title, NEW.description, NEW.shot_size, NEW.camera_movement, NEW.camera_height, NEW.camera_angle_id,
      NEW.lens, NEW.duration_ms, NEW.transition_in, NEW.time_of_day, NEW.weather, NEW.continuity_note, NEW.revision,
      NEW.locked_art_direction_version_id, NEW.locked_at)
     IS DISTINCT FROM
     (OLD.scene_id, OLD.episode_id, OLD.title, OLD.description, OLD.shot_size, OLD.camera_movement, OLD.camera_height, OLD.camera_angle_id,
      OLD.lens, OLD.duration_ms, OLD.transition_in, OLD.time_of_day, OLD.weather, OLD.continuity_note, OLD.revision,
      OLD.locked_art_direction_version_id, OLD.locked_at) THEN
    RAISE EXCEPTION 'shots : plan verrouillé (le déverrouiller explicitement avant de le modifier)' USING ERRCODE = '23514', CONSTRAINT = 'shots_locked_frozen';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER shots_guard BEFORE UPDATE ON shots FOR EACH ROW EXECUTE FUNCTION shots_guard();
--> statement-breakpoint
-- 5) Personnages, temps de jeu et répliques d'un plan verrouillé : aucune modification.
CREATE FUNCTION shot_children_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid uuid;
BEGIN
  sid := CASE WHEN TG_OP = 'DELETE' THEN OLD.shot_id ELSE NEW.shot_id END;
  IF EXISTS (SELECT 1 FROM shots WHERE id = sid AND status = 'locked') THEN
    RAISE EXCEPTION '% : plan verrouillé', TG_TABLE_NAME USING ERRCODE = '23514', CONSTRAINT = 'shots_locked_frozen';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.shot_id IS DISTINCT FROM OLD.shot_id THEN
    RAISE EXCEPTION '% : un élément ne change pas de plan', TG_TABLE_NAME USING ERRCODE = '23514', CONSTRAINT = 'shots_locked_frozen';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
--> statement-breakpoint
CREATE TRIGGER shot_characters_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON shot_characters FOR EACH ROW EXECUTE FUNCTION shot_children_lock_guard();
--> statement-breakpoint
CREATE TRIGGER shot_beats_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON shot_beats FOR EACH ROW EXECUTE FUNCTION shot_children_lock_guard();
--> statement-breakpoint
CREATE TRIGGER dialogue_lines_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON dialogue_lines FOR EACH ROW EXECUTE FUNCTION shot_children_lock_guard();
--> statement-breakpoint
-- 6) Réplique : rattachée à un temps de jeu de type « line » ; sa voix est une version VALIDÉE du même personnage.
CREATE FUNCTION dialogue_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM shot_beats WHERE id = NEW.beat_id AND kind = 'line') THEN
    RAISE EXCEPTION 'dialogue_lines : une réplique appartient à un temps de jeu « réplique »' USING ERRCODE = '23514', CONSTRAINT = 'dialogue_lines_beat_kind';
  END IF;
  IF NEW.voice_version_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.voice_version_id IS DISTINCT FROM OLD.voice_version_id) THEN
    IF NOT EXISTS (SELECT 1 FROM character_voice_versions WHERE id = NEW.voice_version_id AND character_id = NEW.character_id AND status = 'validated') THEN
      RAISE EXCEPTION 'dialogue_lines : la voix d''une réplique est une version validée du personnage' USING ERRCODE = '23514', CONSTRAINT = 'dialogue_lines_voice_validated';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER dialogue_lines_guard BEFORE INSERT OR UPDATE ON dialogue_lines FOR EACH ROW EXECUTE FUNCTION dialogue_lines_guard();
--> statement-breakpoint
-- 7) Un temps de jeu qui porte une réplique reste de type « line ».
CREATE FUNCTION shot_beats_kind_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind <> 'line' AND EXISTS (SELECT 1 FROM dialogue_lines WHERE beat_id = NEW.id) THEN
    RAISE EXCEPTION 'shot_beats : retirer d''abord la réplique' USING ERRCODE = '23514', CONSTRAINT = 'dialogue_lines_beat_kind';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER shot_beats_kind_guard BEFORE UPDATE OF kind ON shot_beats FOR EACH ROW EXECUTE FUNCTION shot_beats_kind_guard();
--> statement-breakpoint
-- 8) Historique des plans : ajout seul.
CREATE TRIGGER shot_revisions_append_only BEFORE UPDATE OR DELETE ON shot_revisions FOR EACH ROW EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER shot_revisions_no_truncate BEFORE TRUNCATE ON shot_revisions FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
