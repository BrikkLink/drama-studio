-- 0008 — Phase 4.5 : coût annoncé par le fournisseur à la création d'une tâche vidéo (ex. Resp.credits PixVerse).
-- Ajouts seuls : 2 colonnes NULL par défaut et 1 contrainte de cohérence. Aucune donnée existante modifiée.
ALTER TABLE "generation_attempts" ADD COLUMN "reported_cost" numeric(20, 10);--> statement-breakpoint
ALTER TABLE "generation_attempts" ADD COLUMN "reported_currency" char(3);--> statement-breakpoint
ALTER TABLE "generation_attempts" ADD CONSTRAINT "generation_attempts_reported_pair" CHECK (("generation_attempts"."reported_cost" is null) = ("generation_attempts"."reported_currency" is null) and ("generation_attempts"."reported_cost" is null or "generation_attempts"."reported_cost" >= 0));