-- Phase 4.10 — graphe de production. Ajouts seuls : 3 types, 4 tables, index, clés étrangères, déclencheurs.
-- Aucune table existante modifiée.
CREATE TYPE "public"."production_result_status" AS ENUM('candidate', 'active', 'replaced', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."production_status" AS ENUM('draft', 'running', 'paused', 'completed', 'canceled');--> statement-breakpoint
CREATE TYPE "public"."production_task_status" AS ENUM('blocked', 'needs_input', 'queued', 'running', 'awaiting_validation', 'validated', 'failed', 'canceled');--> statement-breakpoint
CREATE TABLE "production_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"production_id" uuid NOT NULL,
	"task_id" uuid,
	"from_status" text,
	"to_status" text NOT NULL,
	"actor" text NOT NULL,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "production_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"asset_version_id" uuid,
	"data" jsonb,
	"origin" text NOT NULL,
	"media_job_id" uuid,
	"status" "production_result_status" DEFAULT 'candidate' NOT NULL,
	"note" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_results_origin" CHECK ("production_results"."origin" in ('provided', 'line_audio', 'media_job', 'lipsync_track')),
	CONSTRAINT "production_results_payload" CHECK ("production_results"."asset_version_id" is not null or "production_results"."data" is not null)
);
--> statement-breakpoint
CREATE TABLE "production_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"production_id" uuid NOT NULL,
	"shot_id" uuid,
	"beat_id" uuid,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"position" integer NOT NULL,
	"depends_on" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "production_task_status" DEFAULT 'blocked' NOT NULL,
	"requires_validation" boolean DEFAULT true NOT NULL,
	"stale" boolean DEFAULT false NOT NULL,
	"media_job_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"last_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_tasks_kind" CHECK ("production_tasks"."kind" in ('video', 'voice', 'lipsync', 'mix', 'scene_assembly', 'render')),
	CONSTRAINT "production_tasks_attempts" CHECK ("production_tasks"."attempts" between 0 and 20)
);
--> statement-breakpoint
CREATE TABLE "productions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	"title" text NOT NULL,
	"status" "production_status" DEFAULT 'draft' NOT NULL,
	"settings" jsonb NOT NULL,
	"plan_warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confirmed_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "productions_confirmed" CHECK ("productions"."status" = 'draft' or "productions"."confirmed_at" is not null),
	CONSTRAINT "productions_completed" CHECK (("productions"."status" = 'completed') = ("productions"."completed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "production_events" ADD CONSTRAINT "production_events_production_id_productions_id_fk" FOREIGN KEY ("production_id") REFERENCES "public"."productions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_events" ADD CONSTRAINT "production_events_task_id_production_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."production_tasks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_results" ADD CONSTRAINT "production_results_task_id_production_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."production_tasks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_results" ADD CONSTRAINT "production_results_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_results" ADD CONSTRAINT "production_results_media_job_id_media_jobs_id_fk" FOREIGN KEY ("media_job_id") REFERENCES "public"."media_jobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_tasks" ADD CONSTRAINT "production_tasks_production_id_productions_id_fk" FOREIGN KEY ("production_id") REFERENCES "public"."productions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_tasks" ADD CONSTRAINT "production_tasks_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_tasks" ADD CONSTRAINT "production_tasks_media_job_id_media_jobs_id_fk" FOREIGN KEY ("media_job_id") REFERENCES "public"."media_jobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "productions" ADD CONSTRAINT "productions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "productions" ADD CONSTRAINT "productions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "productions" ADD CONSTRAINT "productions_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "production_events_prod_idx" ON "production_events" USING btree ("production_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "production_results_uq" ON "production_results" USING btree ("task_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "production_results_one_active" ON "production_results" USING btree ("task_id") WHERE "production_results"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "production_tasks_key_uq" ON "production_tasks" USING btree ("production_id","key");--> statement-breakpoint
CREATE INDEX "production_tasks_status_idx" ON "production_tasks" USING btree ("status");--> statement-breakpoint
CREATE INDEX "productions_scene_idx" ON "productions" USING btree ("scene_id");--> statement-breakpoint
CREATE INDEX "productions_owner_idx" ON "productions" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "productions_running_idx" ON "productions" USING btree ("status");
--> statement-breakpoint
-- Déclencheurs écrits à la main.
-- 1) Production : transitions autorisées, réglages figés après confirmation, jamais supprimée, historique.
CREATE FUNCTION productions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'productions : une production ne se supprime jamais' USING ERRCODE = '23514', CONSTRAINT = 'productions_frozen';
  END IF;
  IF OLD.status = 'canceled' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'productions : production annulée, figée' USING ERRCODE = '23514', CONSTRAINT = 'productions_frozen';
  END IF;
  IF OLD.status <> 'draft' AND (NEW.settings, NEW.scene_id, NEW.project_id, NEW.owner_id, NEW.confirmed_at) IS DISTINCT FROM (OLD.settings, OLD.scene_id, OLD.project_id, OLD.owner_id, OLD.confirmed_at) THEN
    RAISE EXCEPTION 'productions : plan confirmé, réglages figés' USING ERRCODE = '23514', CONSTRAINT = 'productions_frozen';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft'   AND NEW.status IN ('running', 'canceled'))
    OR (OLD.status = 'running' AND NEW.status IN ('paused', 'completed', 'canceled'))
    OR (OLD.status = 'paused'  AND NEW.status IN ('running', 'canceled'))
    OR (OLD.status = 'completed' AND NEW.status = 'running')) THEN
    RAISE EXCEPTION 'productions : transition interdite % → %', OLD.status, NEW.status USING ERRCODE = '23514', CONSTRAINT = 'productions_transition';
  END IF;
  IF NEW.status <> OLD.status THEN
    INSERT INTO production_events (production_id, from_status, to_status, actor, note)
    VALUES (NEW.id, OLD.status, NEW.status, coalesce(nullif(current_setting('drama.actor', true), ''), 'système'), nullif(current_setting('drama.reason', true), ''));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER productions_guard BEFORE UPDATE OR DELETE ON productions FOR EACH ROW EXECUTE FUNCTION productions_guard();
--> statement-breakpoint
-- 2) Étapes : jamais supprimées ; clé, dépendances et rattachement immuables ; historique des états.
CREATE FUNCTION production_tasks_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'production_tasks : une étape ne se supprime jamais' USING ERRCODE = '23514', CONSTRAINT = 'production_tasks_frozen';
  END IF;
  IF (NEW.production_id, NEW.shot_id, NEW.beat_id, NEW.key, NEW.kind, NEW.depends_on, NEW.requires_validation, NEW.created_at)
     IS DISTINCT FROM (OLD.production_id, OLD.shot_id, OLD.beat_id, OLD.key, OLD.kind, OLD.depends_on, OLD.requires_validation, OLD.created_at) THEN
    RAISE EXCEPTION 'production_tasks : la structure du plan est figée' USING ERRCODE = '23514', CONSTRAINT = 'production_tasks_frozen';
  END IF;
  IF NEW.status <> OLD.status THEN
    INSERT INTO production_events (production_id, task_id, from_status, to_status, actor, note)
    VALUES (NEW.production_id, NEW.id, OLD.status, NEW.status, coalesce(nullif(current_setting('drama.actor', true), ''), 'système'), nullif(current_setting('drama.reason', true), ''));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER production_tasks_guard BEFORE UPDATE OR DELETE ON production_tasks FOR EACH ROW EXECUTE FUNCTION production_tasks_guard();
--> statement-breakpoint
-- 3) Résultats : contenu immuable ; candidat → actif / rejeté ; actif → remplacé ; remplacé et rejeté figés.
CREATE FUNCTION production_results_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'production_results : un résultat ne se supprime jamais' USING ERRCODE = '23514', CONSTRAINT = 'production_results_frozen';
  END IF;
  IF (NEW.task_id, NEW.version, NEW.asset_version_id, NEW.data, NEW.origin, NEW.media_job_id, NEW.created_at)
     IS DISTINCT FROM (OLD.task_id, OLD.version, OLD.asset_version_id, OLD.data, OLD.origin, OLD.media_job_id, OLD.created_at) THEN
    RAISE EXCEPTION 'production_results : le contenu d''un résultat ne se modifie pas' USING ERRCODE = '23514', CONSTRAINT = 'production_results_frozen';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'candidate' AND NEW.status IN ('active', 'rejected'))
    OR (OLD.status = 'active' AND NEW.status = 'replaced')) THEN
    RAISE EXCEPTION 'production_results : transition interdite % → %', OLD.status, NEW.status USING ERRCODE = '23514', CONSTRAINT = 'production_results_frozen';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER production_results_guard BEFORE UPDATE OR DELETE ON production_results FOR EACH ROW EXECUTE FUNCTION production_results_guard();
--> statement-breakpoint
CREATE TRIGGER production_events_append_only BEFORE UPDATE OR DELETE ON production_events FOR EACH ROW EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER productions_no_truncate BEFORE TRUNCATE ON productions FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER production_tasks_no_truncate BEFORE TRUNCATE ON production_tasks FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER production_results_no_truncate BEFORE TRUNCATE ON production_results FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER production_events_no_truncate BEFORE TRUNCATE ON production_events FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
