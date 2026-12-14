-- Phase 4.11 — contrôle de cohérence. Ajouts : 1 table (coherence_profiles).
-- Seule modification d'un objet existant : la contrainte media_jobs_op est ÉLARGIE (ajout de « analyze ») ;
-- toutes les valeurs déjà présentes restent valides, aucune donnée n'est touchée.
CREATE TABLE "coherence_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"thresholds" jsonb NOT NULL,
	"reference_version_ids" jsonb NOT NULL,
	"auto_check" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coherence_profiles_version" CHECK ("coherence_profiles"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "media_jobs" DROP CONSTRAINT "media_jobs_op";--> statement-breakpoint
ALTER TABLE "coherence_profiles" ADD CONSTRAINT "coherence_profiles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coherence_profiles" ADD CONSTRAINT "coherence_profiles_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coherence_profiles_project_uq" ON "coherence_profiles" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_op" CHECK ("media_jobs"."op" in ('check', 'trim', 'mix_lines', 'assemble', 'render_final', 'analyze'));