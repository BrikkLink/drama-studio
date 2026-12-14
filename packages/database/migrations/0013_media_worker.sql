-- Phase 4.9 — worker média. Ajouts seuls : 1 type, 2 tables (media_jobs, media_job_events), index, clés
-- étrangères et déclencheurs. Aucune table existante modifiée.
CREATE TYPE "public"."media_job_status" AS ENUM('pending', 'running', 'completed', 'failed', 'canceled');--> statement-breakpoint
CREATE TABLE "media_job_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"from_status" "media_job_status",
	"to_status" "media_job_status" NOT NULL,
	"actor" text NOT NULL,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"project_id" uuid,
	"scene_id" uuid,
	"shot_id" uuid,
	"op" text NOT NULL,
	"spec" jsonb NOT NULL,
	"input_version_ids" jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" char(64) NOT NULL,
	"status" "media_job_status" DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 2 NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"cancel_requested_at" timestamp with time zone,
	"result" jsonb,
	"output_asset_version_id" uuid,
	"last_error_code" text,
	"last_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "media_jobs_op" CHECK ("media_jobs"."op" in ('check', 'trim', 'mix_lines', 'assemble', 'render_final')),
	CONSTRAINT "media_jobs_finished" CHECK (("media_jobs"."status" in ('completed', 'failed', 'canceled')) = ("media_jobs"."finished_at" is not null)),
	CONSTRAINT "media_jobs_output" CHECK ("media_jobs"."output_asset_version_id" is null or "media_jobs"."status" = 'completed'),
	CONSTRAINT "media_jobs_attempts" CHECK ("media_jobs"."attempt_count" between 0 and 10 and "media_jobs"."max_attempts" between 1 and 10)
);
--> statement-breakpoint
ALTER TABLE "media_job_events" ADD CONSTRAINT "media_job_events_job_id_media_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."media_jobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_output_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("output_asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_job_events_job_idx" ON "media_job_events" USING btree ("job_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "media_jobs_idem_uq" ON "media_jobs" USING btree ("owner_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "media_jobs_queue_idx" ON "media_jobs" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE INDEX "media_jobs_owner_idx" ON "media_jobs" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "media_jobs_shot_idx" ON "media_jobs" USING btree ("shot_id");--> statement-breakpoint
CREATE INDEX "media_jobs_scene_idx" ON "media_jobs" USING btree ("scene_id");
--> statement-breakpoint
-- Déclencheurs écrits à la main.
-- 1) Transitions autorisées + historique écrit par la base (acteur : drama.actor).
CREATE FUNCTION media_jobs_status_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prev media_job_status;
BEGIN
  prev := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.status END;
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' AND NEW.status <> 'pending' THEN
    RAISE EXCEPTION 'media_jobs : une tâche commence en attente' USING ERRCODE = '23514', CONSTRAINT = 'media_jobs_transition';
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('running', 'failed', 'canceled'))
    OR (OLD.status = 'running' AND NEW.status IN ('completed', 'pending', 'failed', 'canceled'))
    OR (OLD.status = 'failed'  AND NEW.status = 'pending')) THEN
    RAISE EXCEPTION 'media_jobs : transition interdite % → %', OLD.status, NEW.status USING ERRCODE = '23514', CONSTRAINT = 'media_jobs_transition';
  END IF;
  INSERT INTO media_job_events (job_id, from_status, to_status, actor, note)
  VALUES (NEW.id, prev, NEW.status, coalesce(nullif(current_setting('drama.actor', true), ''), 'système'), nullif(current_setting('drama.reason', true), ''));
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER media_jobs_status_guard AFTER INSERT OR UPDATE OF status ON media_jobs FOR EACH ROW EXECUTE FUNCTION media_jobs_status_guard();
--> statement-breakpoint
-- 2) Une tâche terminée ou annulée est figée ; aucune tâche ne se supprime ; entrées et propriétaire immuables.
CREATE FUNCTION media_jobs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'media_jobs : une tâche ne se supprime jamais' USING ERRCODE = '23514', CONSTRAINT = 'media_jobs_frozen';
  END IF;
  IF OLD.status IN ('completed', 'canceled') THEN
    RAISE EXCEPTION 'media_jobs : tâche terminée, figée' USING ERRCODE = '23514', CONSTRAINT = 'media_jobs_frozen';
  END IF;
  IF (NEW.owner_id, NEW.op, NEW.spec, NEW.input_version_ids, NEW.idempotency_key, NEW.request_hash, NEW.project_id, NEW.scene_id, NEW.shot_id, NEW.created_at)
     IS DISTINCT FROM (OLD.owner_id, OLD.op, OLD.spec, OLD.input_version_ids, OLD.idempotency_key, OLD.request_hash, OLD.project_id, OLD.scene_id, OLD.shot_id, OLD.created_at) THEN
    RAISE EXCEPTION 'media_jobs : les entrées d''une tâche sont figées' USING ERRCODE = '23514', CONSTRAINT = 'media_jobs_frozen';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER media_jobs_guard BEFORE UPDATE OR DELETE ON media_jobs FOR EACH ROW EXECUTE FUNCTION media_jobs_guard();
--> statement-breakpoint
CREATE TRIGGER media_jobs_no_truncate BEFORE TRUNCATE ON media_jobs FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER media_job_events_append_only BEFORE UPDATE OR DELETE ON media_job_events FOR EACH ROW EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER media_job_events_no_truncate BEFORE TRUNCATE ON media_job_events FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
