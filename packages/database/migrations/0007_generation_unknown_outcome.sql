-- 0007 — Phase 4.4 : « résultat inconnu », nature des coûts imposée par la base, devises, précision des coûts.
-- Rien n'est supprimé ni réécrit dans les données :
--  - 3 colonnes ajoutées sur generation_requests (valeurs par défaut sûres) ;
--  - cost_records.amount passe de numeric(14,6) à numeric(20,10) : élargissement SANS perte (tarifs publiés à 7 décimales) ;
--  - 1 index unique + 1 clé étrangère (la nature d'un coût = celle de sa demande) ; 3 contraintes ;
--  - « cost_records_source » est remplacée par une version qui accepte 2 valeurs de plus (presumed, confirmed).
-- Ordre réglé à la main : l'index unique (id, cost_nature) avant la clé étrangère qui s'y appuie.
CREATE UNIQUE INDEX "generation_requests_id_nature_uq" ON "generation_requests" USING btree ("id","cost_nature");
--> statement-breakpoint
ALTER TABLE "cost_records" DROP CONSTRAINT "cost_records_source";
--> statement-breakpoint
ALTER TABLE "cost_records" ALTER COLUMN "amount" SET DATA TYPE numeric(20, 10);
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD COLUMN "outcome_unknown" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD COLUMN "unknown_resolution" text;
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD COLUMN "unknown_resolved_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "cost_records" ADD CONSTRAINT "cost_records_same_nature_fk" FOREIGN KEY ("request_id","nature") REFERENCES "public"."generation_requests"("id","cost_nature") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_currency" CHECK ("budgets"."currency" in ('EUR','USD'));
--> statement-breakpoint
ALTER TABLE "cost_records" ADD CONSTRAINT "cost_records_currency" CHECK ("cost_records"."currency" in ('EUR','USD'));
--> statement-breakpoint
ALTER TABLE "cost_records" ADD CONSTRAINT "cost_records_source" CHECK ("cost_records"."source" in ('published','reported','unknown','presumed','confirmed'));
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_unknown_resolution" CHECK (("generation_requests"."unknown_resolution" is null or ("generation_requests"."outcome_unknown" and "generation_requests"."unknown_resolution" in ('not_executed','executed','resubmitted')))
    and (("generation_requests"."unknown_resolution" is null) = ("generation_requests"."unknown_resolved_at" is null)));
