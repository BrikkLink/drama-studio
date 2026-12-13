-- Migration 0006 (phase 4.3, moteur de génération) : AJOUTS uniquement — 6 types, 7 tables, 2 index uniques
-- sur des tables existantes (projects, prompt_templates : (id, owner_id), sans changer aucune colonne ni donnée),
-- et des déclencheurs (fin de fichier). Ordre ajusté : index uniques AVANT les clés étrangères composées.
CREATE TYPE "public"."generation_attempt_status" AS ENUM('submitting', 'running', 'succeeded', 'failed', 'abandoned');
--> statement-breakpoint
CREATE TYPE "public"."budget_period" AS ENUM('month', 'total');
--> statement-breakpoint
CREATE TYPE "public"."budget_scope" AS ENUM('user', 'project', 'episode');
--> statement-breakpoint
CREATE TYPE "public"."cost_nature" AS ENUM('real', 'simulated');
--> statement-breakpoint
CREATE TYPE "public"."cost_type" AS ENUM('estimated', 'actual');
--> statement-breakpoint
CREATE TYPE "public"."generation_status" AS ENUM('queued', 'preparing', 'running', 'succeeded', 'failed', 'cancelled');
--> statement-breakpoint
CREATE TABLE "budget_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"budget_id" uuid NOT NULL,
	"limit_amount" numeric(14, 6) NOT NULL,
	"projected_amount" numeric(14, 6),
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"scope" "budget_scope" NOT NULL,
	"project_id" uuid,
	"episode_id" uuid,
	"period" "budget_period" NOT NULL,
	"nature" "cost_nature" NOT NULL,
	"limit_amount" numeric(14, 6) NOT NULL,
	"currency" char(3) DEFAULT 'EUR' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budgets_scope_target" CHECK (("budgets"."scope" = 'user' and "budgets"."project_id" is null and "budgets"."episode_id" is null)
    or ("budgets"."scope" = 'project' and "budgets"."project_id" is not null and "budgets"."episode_id" is null)
    or ("budgets"."scope" = 'episode' and "budgets"."episode_id" is not null and "budgets"."project_id" is null)),
	CONSTRAINT "budgets_limit_pos" CHECK ("budgets"."limit_amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "cost_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"attempt_id" uuid,
	"project_id" uuid,
	"episode_id" uuid,
	"adapter_id" text NOT NULL,
	"model_id" text NOT NULL,
	"type" "cost_type" NOT NULL,
	"nature" "cost_nature" NOT NULL,
	"amount" numeric(14, 6),
	"currency" char(3) DEFAULT 'EUR' NOT NULL,
	"unit" text,
	"quantity" numeric(14, 4),
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cost_records_amount_pos" CHECK ("cost_records"."amount" is null or "cost_records"."amount" >= 0),
	CONSTRAINT "cost_records_actual_has_attempt" CHECK (("cost_records"."type" = 'actual') = ("cost_records"."attempt_id" is not null)),
	CONSTRAINT "cost_records_source" CHECK ("cost_records"."source" in ('published','reported','unknown'))
);
--> statement-breakpoint
CREATE TABLE "generation_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"attempt_no" integer NOT NULL,
	"status" "generation_attempt_status" DEFAULT 'submitting' NOT NULL,
	"submit_key" text NOT NULL,
	"remote_job_id" text,
	"submit_tries" integer DEFAULT 0 NOT NULL,
	"worker_id" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"error_code" text,
	"error_message" text,
	"retryable" boolean,
	CONSTRAINT "generation_attempts_no_pos" CHECK ("generation_attempts"."attempt_no" > 0),
	CONSTRAINT "generation_attempts_finished" CHECK (("generation_attempts"."status" in ('succeeded','failed','abandoned')) = ("generation_attempts"."finished_at" is not null)),
	CONSTRAINT "generation_attempts_failed_code" CHECK ("generation_attempts"."status" not in ('failed','abandoned') or "generation_attempts"."error_code" is not null)
);
--> statement-breakpoint
CREATE TABLE "generation_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"from_status" "generation_status",
	"to_status" "generation_status" NOT NULL,
	"attempt_no" integer,
	"actor" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "generation_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"project_id" uuid,
	"episode_id" uuid,
	"scene_id" uuid,
	"template_id" uuid NOT NULL,
	"template_version_id" uuid NOT NULL,
	"adapter_id" text NOT NULL,
	"model_id" text NOT NULL,
	"kind" "generation_kind" NOT NULL,
	"rendered_prompt" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reference_asset_version_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cost_nature" "cost_nature" NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" char(64) NOT NULL,
	"status" "generation_status" DEFAULT 'queued' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"manual_retries" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"deadline_at" timestamp with time zone NOT NULL,
	"cancel_requested_at" timestamp with time zone,
	"last_error_code" text,
	"last_error_message" text,
	"budget_override" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "generation_requests_terminal_finished" CHECK (("generation_requests"."status" in ('succeeded','failed','cancelled')) = ("generation_requests"."finished_at" is not null)),
	CONSTRAINT "generation_requests_lease_pair" CHECK (("generation_requests"."lease_owner" is null) = ("generation_requests"."lease_expires_at" is null)),
	CONSTRAINT "generation_requests_failed_has_code" CHECK ("generation_requests"."status" <> 'failed' or "generation_requests"."last_error_code" is not null),
	CONSTRAINT "generation_requests_attempts" CHECK ("generation_requests"."attempt_count" between 0 and 50 and "generation_requests"."max_attempts" between 1 and 10 and "generation_requests"."manual_retries" between 0 and 20),
	CONSTRAINT "generation_requests_idem_format" CHECK (char_length("generation_requests"."idempotency_key") between 8 and 128),
	CONSTRAINT "generation_requests_prompt_len" CHECK (char_length("generation_requests"."rendered_prompt") between 1 and 20000)
);
--> statement-breakpoint
CREATE TABLE "generation_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"asset_id" uuid NOT NULL,
	"asset_version_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_results_position_pos" CHECK ("generation_results"."position" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "budget_overrides_uq" ON "budget_overrides" USING btree ("request_id","budget_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "budgets_one_active" ON "budgets" USING btree ("owner_id","scope",coalesce("project_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("episode_id", '00000000-0000-0000-0000-000000000000'::uuid),"period","nature") WHERE "budgets"."archived_at" is null;
--> statement-breakpoint
CREATE UNIQUE INDEX "cost_records_one_estimate" ON "cost_records" USING btree ("request_id") WHERE "cost_records"."type" = 'estimated';
--> statement-breakpoint
CREATE UNIQUE INDEX "cost_records_one_actual_per_attempt" ON "cost_records" USING btree ("attempt_id") WHERE "cost_records"."type" = 'actual';
--> statement-breakpoint
CREATE INDEX "cost_records_owner_idx" ON "cost_records" USING btree ("owner_id","nature","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "generation_attempts_no_uq" ON "generation_attempts" USING btree ("request_id","attempt_no");
--> statement-breakpoint
CREATE UNIQUE INDEX "generation_attempts_id_request_uq" ON "generation_attempts" USING btree ("id","request_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "generation_attempts_submit_key_uq" ON "generation_attempts" USING btree ("submit_key");
--> statement-breakpoint
CREATE INDEX "generation_events_request_idx" ON "generation_events" USING btree ("request_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "generation_requests_idem_uq" ON "generation_requests" USING btree ("owner_id","idempotency_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "generation_requests_id_owner_uq" ON "generation_requests" USING btree ("id","owner_id");
--> statement-breakpoint
CREATE INDEX "generation_requests_queue_idx" ON "generation_requests" USING btree ("status","next_run_at");
--> statement-breakpoint
CREATE INDEX "generation_requests_owner_idx" ON "generation_requests" USING btree ("owner_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "generation_results_position_uq" ON "generation_results" USING btree ("request_id","position");
--> statement-breakpoint
CREATE UNIQUE INDEX "projects_id_owner_uq" ON "projects" USING btree ("id","owner_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_templates_id_owner_uq" ON "prompt_templates" USING btree ("id","owner_id");
--> statement-breakpoint
ALTER TABLE "budget_overrides" ADD CONSTRAINT "budget_overrides_budget_id_budgets_id_fk" FOREIGN KEY ("budget_id") REFERENCES "public"."budgets"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "budget_overrides" ADD CONSTRAINT "budget_overrides_request_same_owner_fk" FOREIGN KEY ("request_id","owner_id") REFERENCES "public"."generation_requests"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_project_same_owner_fk" FOREIGN KEY ("project_id","owner_id") REFERENCES "public"."projects"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cost_records" ADD CONSTRAINT "cost_records_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cost_records" ADD CONSTRAINT "cost_records_request_same_owner_fk" FOREIGN KEY ("request_id","owner_id") REFERENCES "public"."generation_requests"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cost_records" ADD CONSTRAINT "cost_records_attempt_same_request_fk" FOREIGN KEY ("attempt_id","request_id") REFERENCES "public"."generation_attempts"("id","request_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cost_records" ADD CONSTRAINT "cost_records_project_same_owner_fk" FOREIGN KEY ("project_id","owner_id") REFERENCES "public"."projects"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_attempts" ADD CONSTRAINT "generation_attempts_request_id_generation_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."generation_requests"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_events" ADD CONSTRAINT "generation_events_request_id_generation_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."generation_requests"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_project_same_owner_fk" FOREIGN KEY ("project_id","owner_id") REFERENCES "public"."projects"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_template_same_owner_fk" FOREIGN KEY ("template_id","owner_id") REFERENCES "public"."prompt_templates"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_version_same_template_fk" FOREIGN KEY ("template_version_id","template_id") REFERENCES "public"."prompt_template_versions"("id","template_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_results" ADD CONSTRAINT "generation_results_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_results" ADD CONSTRAINT "generation_results_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_results" ADD CONSTRAINT "generation_results_attempt_same_request_fk" FOREIGN KEY ("attempt_id","request_id") REFERENCES "public"."generation_attempts"("id","request_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- ---------------------------------------------------------------------------------------------
-- Déclencheurs écrits à la main (drizzle-kit ne gère pas les déclencheurs).
-- 1) Toute transition d'état d'une génération est validée PAR LA BASE et inscrite dans generation_events.
--    L'auteur et le motif viennent de set_config('drama.actor' / 'drama.reason', …, true) dans la transaction.
CREATE FUNCTION generation_status_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' THEN
      RAISE EXCEPTION 'generation_requests : état initial interdit (%)', NEW.status USING ERRCODE = '23514', CONSTRAINT = 'generation_status_transition';
    END IF;
  ELSIF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  ELSE
    t := OLD.status::text || '>' || NEW.status::text;
    IF t NOT IN ('queued>preparing', 'queued>cancelled', 'queued>failed',
                 'preparing>running', 'preparing>queued', 'preparing>failed', 'preparing>cancelled',
                 'running>succeeded', 'running>failed', 'running>queued', 'running>cancelled',
                 'failed>queued') THEN
      RAISE EXCEPTION 'generation_requests : transition interdite %', t USING ERRCODE = '23514', CONSTRAINT = 'generation_status_transition';
    END IF;
  END IF;
  INSERT INTO generation_events (request_id, from_status, to_status, attempt_no, actor, reason)
  VALUES (NEW.id, CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.status END, NEW.status, NEW.attempt_count,
          coalesce(nullif(current_setting('drama.actor', true), ''), 'system'),
          nullif(current_setting('drama.reason', true), ''));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER generation_requests_status_guard AFTER INSERT OR UPDATE OF status ON generation_requests
  FOR EACH ROW EXECUTE FUNCTION generation_status_guard();
--> statement-breakpoint
-- 2) Historique des états et journal des coûts : ni modification, ni suppression, ni vidage.
CREATE FUNCTION drama_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% est en ajout seul : % interdit', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END $$;
--> statement-breakpoint
CREATE TRIGGER generation_events_append_only BEFORE UPDATE OR DELETE ON generation_events FOR EACH ROW EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER generation_events_no_truncate BEFORE TRUNCATE ON generation_events FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER cost_records_append_only BEFORE UPDATE OR DELETE ON cost_records FOR EACH ROW EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER cost_records_no_truncate BEFORE TRUNCATE ON cost_records FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
