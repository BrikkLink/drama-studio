-- Phase 7 — Final Cut. Ajouts : 3 tables (timelines, timeline_revisions, timeline_exports), déclencheurs.
-- Seule modification d'un objet existant : contrainte media_jobs_op ÉLARGIE (render_timeline, clean_audio) ;
-- toutes les valeurs existantes restent valides, aucune donnée touchée.
CREATE TABLE "timeline_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"timeline_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"preview" boolean NOT NULL,
	"media_job_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeline_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"timeline_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timelines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"production_id" uuid,
	"title" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"data" jsonb NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timelines_revision" CHECK ("timelines"."revision" >= 1),
	CONSTRAINT "timelines_title" CHECK (char_length("timelines"."title") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "media_jobs" DROP CONSTRAINT "media_jobs_op";--> statement-breakpoint
ALTER TABLE "timeline_exports" ADD CONSTRAINT "timeline_exports_timeline_id_timelines_id_fk" FOREIGN KEY ("timeline_id") REFERENCES "public"."timelines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline_exports" ADD CONSTRAINT "timeline_exports_media_job_id_media_jobs_id_fk" FOREIGN KEY ("media_job_id") REFERENCES "public"."media_jobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeline_revisions" ADD CONSTRAINT "timeline_revisions_timeline_id_timelines_id_fk" FOREIGN KEY ("timeline_id") REFERENCES "public"."timelines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timelines" ADD CONSTRAINT "timelines_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timelines" ADD CONSTRAINT "timelines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timelines" ADD CONSTRAINT "timelines_production_id_productions_id_fk" FOREIGN KEY ("production_id") REFERENCES "public"."productions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "timeline_exports_tl_idx" ON "timeline_exports" USING btree ("timeline_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "timeline_exports_job_uq" ON "timeline_exports" USING btree ("media_job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "timeline_revisions_uq" ON "timeline_revisions" USING btree ("timeline_id","revision");--> statement-breakpoint
CREATE INDEX "timelines_owner_idx" ON "timelines" USING btree ("owner_id","updated_at");--> statement-breakpoint
CREATE INDEX "timelines_project_idx" ON "timelines" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_op" CHECK ("media_jobs"."op" in ('check', 'trim', 'mix_lines', 'assemble', 'render_final', 'analyze', 'render_timeline', 'clean_audio'));
--> statement-breakpoint
CREATE TRIGGER timeline_revisions_append_only BEFORE UPDATE OR DELETE ON timeline_revisions FOR EACH ROW EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER timeline_exports_append_only BEFORE UPDATE OR DELETE ON timeline_exports FOR EACH ROW EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER timeline_revisions_no_truncate BEFORE TRUNCATE ON timeline_revisions FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER timeline_exports_no_truncate BEFORE TRUNCATE ON timeline_exports FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER timelines_no_truncate BEFORE TRUNCATE ON timelines FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
-- Une timeline ne se supprime jamais (archivage seulement).
CREATE FUNCTION timelines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'timelines : une timeline ne se supprime jamais (archive-la)' USING ERRCODE = '23514', CONSTRAINT = 'timelines_frozen';
END $$;
--> statement-breakpoint
CREATE TRIGGER timelines_guard BEFORE DELETE ON timelines FOR EACH ROW EXECUTE FUNCTION timelines_guard();
