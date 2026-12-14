-- 0012 — Phase 4.8 : synchronisation labiale et performance de personnage.
-- Ajouts seuls : 1 type, 4 tables (lipsync_tracks, shot_performances, lipsync_jobs, lipsync_job_events),
-- 8 colonnes sur dialogue_lines (toutes avec valeur par défaut sûre ou NULL), 1 contrainte CHECK, index, clés
-- étrangères et déclencheurs. Aucune donnée existante modifiée.
-- Ordre : types, tables, colonnes, index AVANT les clés étrangères qui s'y appuient.
CREATE TYPE "public"."lipsync_job_status" AS ENUM('pending', 'preparing', 'running', 'completed', 'failed', 'canceled');
--> statement-breakpoint
CREATE TABLE "lipsync_job_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"from_status" "lipsync_job_status",
	"to_status" "lipsync_job_status" NOT NULL,
	"actor" text NOT NULL,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lipsync_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"shot_id" uuid NOT NULL,
	"track_id" uuid NOT NULL,
	"adapter_id" text NOT NULL,
	"model_id" text NOT NULL,
	"status" "lipsync_job_status" DEFAULT 'pending' NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" char(64) NOT NULL,
	"input" jsonb NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"submit_tries" integer DEFAULT 0 NOT NULL,
	"remote_job_id" text,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"deadline_at" timestamp with time zone NOT NULL,
	"cancel_requested_at" timestamp with time zone,
	"outcome_unknown" boolean DEFAULT false NOT NULL,
	"unknown_resolution" text,
	"cost_nature" "cost_nature" NOT NULL,
	"estimated_amount" numeric(20, 10),
	"actual_amount" numeric(20, 10),
	"currency" text DEFAULT 'EUR' NOT NULL,
	"result" jsonb,
	"last_error_code" text,
	"last_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "lipsync_jobs_unknown" CHECK ("lipsync_jobs"."unknown_resolution" is null or "lipsync_jobs"."unknown_resolution" in ('not_executed', 'executed', 'resubmitted')),
	CONSTRAINT "lipsync_jobs_finished" CHECK (("lipsync_jobs"."status" in ('completed', 'failed', 'canceled')) = ("lipsync_jobs"."finished_at" is not null)),
	CONSTRAINT "lipsync_jobs_currency" CHECK ("lipsync_jobs"."currency" in ('EUR', 'USD'))
);
--> statement-breakpoint
CREATE TABLE "lipsync_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"beat_id" uuid,
	"shot_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" "reference_status" DEFAULT 'draft' NOT NULL,
	"voice_version_id" uuid,
	"audio_asset_version_id" uuid,
	"duration_ms" integer NOT NULL,
	"duration_source" text NOT NULL,
	"generator" text NOT NULL,
	"input_hash" char(64) NOT NULL,
	"data" jsonb NOT NULL,
	"note" text,
	"validated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lipsync_tracks_version" CHECK ("lipsync_tracks"."version" >= 1),
	CONSTRAINT "lipsync_tracks_validated_at" CHECK (("lipsync_tracks"."status" = 'validated') = ("lipsync_tracks"."validated_at" is not null)),
	CONSTRAINT "lipsync_tracks_duration" CHECK ("lipsync_tracks"."duration_ms" between 100 and 120000 and "lipsync_tracks"."duration_source" in ('estimated', 'measured')),
	CONSTRAINT "lipsync_tracks_note" CHECK ("lipsync_tracks"."note" is null or char_length("lipsync_tracks"."note") <= 500)
);
--> statement-breakpoint
CREATE TABLE "shot_performances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shot_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" "reference_status" DEFAULT 'draft' NOT NULL,
	"shot_revision" integer NOT NULL,
	"art_direction_version_id" uuid,
	"directions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"data" jsonb NOT NULL,
	"hash" char(64) NOT NULL,
	"note" text,
	"validated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shot_performances_version" CHECK ("shot_performances"."version" >= 1 and "shot_performances"."shot_revision" >= 1),
	CONSTRAINT "shot_performances_validated_at" CHECK (("shot_performances"."status" = 'validated') = ("shot_performances"."validated_at" is not null)),
	CONSTRAINT "shot_performances_note" CHECK ("shot_performances"."note" is null or char_length("shot_performances"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD COLUMN "audio_asset_version_id" uuid;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD COLUMN "rate" real DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD COLUMN "articulation" real DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD COLUMN "pause_before_ms" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD COLUMN "pause_after_ms" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD COLUMN "sync_offset_ms" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD COLUMN "emotion" text;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD COLUMN "continues_from_beat_id" uuid;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD CONSTRAINT "dialogue_lines_perf" CHECK ("dialogue_lines"."rate" between 0.5 and 2 and "dialogue_lines"."articulation" between 0.3 and 1.5
    and "dialogue_lines"."pause_before_ms" between 0 and 5000 and "dialogue_lines"."pause_after_ms" between 0 and 5000 and "dialogue_lines"."sync_offset_ms" between -500 and 500
    and coalesce(char_length("dialogue_lines"."emotion"), 0) <= 80 and ("dialogue_lines"."continues_from_beat_id" is null or "dialogue_lines"."continues_from_beat_id" <> "dialogue_lines"."beat_id"));
--> statement-breakpoint
CREATE INDEX "lipsync_job_events_job_idx" ON "lipsync_job_events" USING btree ("job_id","at");
--> statement-breakpoint
CREATE UNIQUE INDEX "lipsync_jobs_idem_uq" ON "lipsync_jobs" USING btree ("owner_id","idempotency_key");
--> statement-breakpoint
CREATE INDEX "lipsync_jobs_queue_idx" ON "lipsync_jobs" USING btree ("status","next_run_at");
--> statement-breakpoint
CREATE INDEX "lipsync_jobs_shot_idx" ON "lipsync_jobs" USING btree ("shot_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "lipsync_tracks_uq" ON "lipsync_tracks" USING btree ("beat_id","version");
--> statement-breakpoint
CREATE INDEX "lipsync_tracks_shot_idx" ON "lipsync_tracks" USING btree ("shot_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "shot_performances_uq" ON "shot_performances" USING btree ("shot_id","version");
--> statement-breakpoint
CREATE UNIQUE INDEX "dialogue_lines_beat_char_uq" ON "dialogue_lines" USING btree ("beat_id","character_id");
--> statement-breakpoint
ALTER TABLE "lipsync_job_events" ADD CONSTRAINT "lipsync_job_events_job_id_lipsync_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."lipsync_jobs"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lipsync_jobs" ADD CONSTRAINT "lipsync_jobs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lipsync_jobs" ADD CONSTRAINT "lipsync_jobs_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lipsync_jobs" ADD CONSTRAINT "lipsync_jobs_track_id_lipsync_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."lipsync_tracks"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lipsync_tracks" ADD CONSTRAINT "lipsync_tracks_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lipsync_tracks" ADD CONSTRAINT "lipsync_tracks_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lipsync_tracks" ADD CONSTRAINT "lipsync_tracks_audio_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("audio_asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lipsync_tracks" ADD CONSTRAINT "lipsync_tracks_voice_same_char_fk" FOREIGN KEY ("voice_version_id","character_id") REFERENCES "public"."character_voice_versions"("id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_performances" ADD CONSTRAINT "shot_performances_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shot_performances" ADD CONSTRAINT "shot_performances_art_direction_version_id_art_direction_versions_id_fk" FOREIGN KEY ("art_direction_version_id") REFERENCES "public"."art_direction_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dialogue_lines" ADD CONSTRAINT "dialogue_lines_audio_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("audio_asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- Clés étrangères écrites à la main (PostgreSQL ≥ 15 : « ON DELETE SET NULL (colonne) », hors de portée de Drizzle).
-- Supprimer une réplique ne supprime ni ne modifie le contenu de ses pistes : elles restent dans l'historique.
ALTER TABLE "dialogue_lines" ADD CONSTRAINT "dialogue_lines_continues_fk" FOREIGN KEY ("continues_from_beat_id","character_id") REFERENCES "public"."dialogue_lines"("beat_id","character_id") ON DELETE SET NULL ("continues_from_beat_id");
--> statement-breakpoint
ALTER TABLE "lipsync_tracks" ADD CONSTRAINT "lipsync_tracks_line_fk" FOREIGN KEY ("beat_id","character_id") REFERENCES "public"."dialogue_lines"("beat_id","character_id") ON DELETE SET NULL ("beat_id");
--> statement-breakpoint
-- Déclencheurs écrits à la main.
-- 1) Piste labiale : jamais supprimée ; son contenu calculé ne change jamais ; brouillon → validée / rejetée ;
--    validée ou rejetée = figée. Seule exception : beat_id remis à NULL quand la réplique est supprimée.
CREATE FUNCTION lipsync_tracks_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'lipsync_tracks : une piste labiale ne se supprime jamais' USING ERRCODE = '23514', CONSTRAINT = 'lipsync_tracks_frozen';
  END IF;
  IF NEW.beat_id IS NULL AND OLD.beat_id IS NOT NULL
     AND (NEW.status, NEW.validated_at, NEW.note, NEW.data, NEW.input_hash, NEW.duration_ms) IS NOT DISTINCT FROM (OLD.status, OLD.validated_at, OLD.note, OLD.data, OLD.input_hash, OLD.duration_ms) THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'lipsync_tracks : piste figée (calculer une nouvelle version)' USING ERRCODE = '23514', CONSTRAINT = 'lipsync_tracks_frozen';
  END IF;
  IF (NEW.beat_id, NEW.shot_id, NEW.character_id, NEW.version, NEW.voice_version_id, NEW.audio_asset_version_id, NEW.duration_ms,
      NEW.duration_source, NEW.generator, NEW.input_hash, NEW.data, NEW.created_at)
     IS DISTINCT FROM
     (OLD.beat_id, OLD.shot_id, OLD.character_id, OLD.version, OLD.voice_version_id, OLD.audio_asset_version_id, OLD.duration_ms,
      OLD.duration_source, OLD.generator, OLD.input_hash, OLD.data, OLD.created_at) THEN
    RAISE EXCEPTION 'lipsync_tracks : le contenu d''une piste ne se modifie pas' USING ERRCODE = '23514', CONSTRAINT = 'lipsync_tracks_frozen';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER lipsync_tracks_guard BEFORE UPDATE OR DELETE ON lipsync_tracks FOR EACH ROW EXECUTE FUNCTION lipsync_tracks_guard();
--> statement-breakpoint
CREATE TRIGGER lipsync_tracks_no_truncate BEFORE TRUNCATE ON lipsync_tracks FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
-- 2) Performance : jamais supprimée ; validée ou rejetée = figée (« performance verrouillée »).
CREATE FUNCTION shot_performances_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'shot_performances : une performance ne se supprime jamais' USING ERRCODE = '23514', CONSTRAINT = 'shot_performances_frozen';
  END IF;
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'shot_performances : performance figée (créer une nouvelle version)' USING ERRCODE = '23514', CONSTRAINT = 'shot_performances_frozen';
  END IF;
  IF (NEW.shot_id, NEW.version, NEW.created_at) IS DISTINCT FROM (OLD.shot_id, OLD.version, OLD.created_at) THEN
    RAISE EXCEPTION 'shot_performances : rattachement et numéro immuables' USING ERRCODE = '23514', CONSTRAINT = 'shot_performances_frozen';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER shot_performances_guard BEFORE UPDATE OR DELETE ON shot_performances FOR EACH ROW EXECUTE FUNCTION shot_performances_guard();
--> statement-breakpoint
CREATE TRIGGER shot_performances_no_truncate BEFORE TRUNCATE ON shot_performances FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
-- 3) Tâches de lip sync : transitions d'état autorisées et historique écrit par la base (acteur : drama.actor).
CREATE FUNCTION lipsync_jobs_status_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prev lipsync_job_status;
BEGIN
  prev := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.status END;
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' AND NEW.status <> 'pending' THEN
    RAISE EXCEPTION 'lipsync_jobs : une tâche commence en attente' USING ERRCODE = '23514', CONSTRAINT = 'lipsync_jobs_transition';
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (
       (OLD.status = 'pending'   AND NEW.status IN ('preparing', 'failed', 'canceled'))
    OR (OLD.status = 'preparing' AND NEW.status IN ('running', 'pending', 'failed', 'canceled'))
    OR (OLD.status = 'running'   AND NEW.status IN ('completed', 'pending', 'failed', 'canceled'))
    OR (OLD.status = 'failed'    AND NEW.status = 'pending' AND NEW.unknown_resolution = 'resubmitted')) THEN
    RAISE EXCEPTION 'lipsync_jobs : transition interdite % → %', OLD.status, NEW.status USING ERRCODE = '23514', CONSTRAINT = 'lipsync_jobs_transition';
  END IF;
  INSERT INTO lipsync_job_events (job_id, from_status, to_status, actor, note)
  VALUES (NEW.id, prev, NEW.status, coalesce(nullif(current_setting('drama.actor', true), ''), 'système'), nullif(current_setting('drama.reason', true), ''));
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER lipsync_jobs_status_guard AFTER INSERT OR UPDATE OF status ON lipsync_jobs FOR EACH ROW EXECUTE FUNCTION lipsync_jobs_status_guard();
--> statement-breakpoint
CREATE TRIGGER lipsync_job_events_append_only BEFORE UPDATE OR DELETE ON lipsync_job_events FOR EACH ROW EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER lipsync_job_events_no_truncate BEFORE TRUNCATE ON lipsync_job_events FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
