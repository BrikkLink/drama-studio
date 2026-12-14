-- 0009 — Phase 4.5 bis : issue précise des annulations et comptabilité des remboursements.
-- Ajouts seuls : 1 table (refund_records, en ajout seul), 2 colonnes NULL sur generation_requests, 1 index unique
-- sur cost_records (clé composée pour la clé étrangère), 2 contraintes. Aucune donnée existante modifiée :
-- les annulations antérieures gardent cancel_state NULL (issue distante non suivie à l'époque).
CREATE TABLE "refund_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "refund_records_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"owner_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"cost_record_id" uuid NOT NULL,
	"nature" "cost_nature" NOT NULL,
	"status" text NOT NULL,
	"amount" numeric(20, 10),
	"currency" char(3) NOT NULL,
	"source" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refund_records_status" CHECK ("refund_records"."status" in ('unknown','confirmed','refused')),
	CONSTRAINT "refund_records_amount" CHECK (("refund_records"."status" = 'confirmed') = ("refund_records"."amount" is not null) and ("refund_records"."amount" is null or "refund_records"."amount" > 0)),
	CONSTRAINT "refund_records_source" CHECK ("refund_records"."source" in ('provider_policy','user','simulated')),
	CONSTRAINT "refund_records_currency" CHECK ("refund_records"."currency" in ('EUR','USD')),
	CONSTRAINT "refund_records_note" CHECK ("refund_records"."note" is null or char_length("refund_records"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "generation_requests" ADD COLUMN "cancel_state" text;--> statement-breakpoint
ALTER TABLE "generation_requests" ADD COLUMN "watch_until" timestamp with time zone;--> statement-breakpoint
-- L'index unique doit exister AVANT la clé étrangère qui s'y appuie.
CREATE UNIQUE INDEX "cost_records_id_request_owner_uq" ON "cost_records" USING btree ("id","request_id","owner_id");--> statement-breakpoint
ALTER TABLE "refund_records" ADD CONSTRAINT "refund_records_cost_fk" FOREIGN KEY ("cost_record_id","request_id","owner_id") REFERENCES "public"."cost_records"("id","request_id","owner_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_records" ADD CONSTRAINT "refund_records_same_nature_fk" FOREIGN KEY ("request_id","nature") REFERENCES "public"."generation_requests"("id","cost_nature") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "refund_records_cost_idx" ON "refund_records" USING btree ("cost_record_id","seq");--> statement-breakpoint
CREATE INDEX "refund_records_owner_idx" ON "refund_records" USING btree ("owner_id","nature");--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_cancel_state" CHECK ("generation_requests"."cancel_state" is null or ("generation_requests"."status" = 'cancelled' and "generation_requests"."cancel_state" in ('before_submit','remote_cancelled','watching','completed_after_cancel','failed_after_cancel','remote_unknown')));--> statement-breakpoint
ALTER TABLE "generation_requests" ADD CONSTRAINT "generation_requests_watch_until" CHECK (("generation_requests"."cancel_state" = 'watching') = ("generation_requests"."watch_until" is not null));
--> statement-breakpoint
-- Déclencheurs écrits à la main (drizzle-kit ne gère pas les déclencheurs).
-- 1) Un remboursement porte sur un coût RÉEL chiffré, dans la même devise, sans dépasser ce coût ;
--    un état final (confirmed / refused) ne peut plus changer : une erreur se corrige hors application, jamais en silence.
CREATE FUNCTION refund_records_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  last_status text;
BEGIN
  SELECT type, amount, currency, owner_id, request_id INTO c FROM cost_records WHERE id = NEW.cost_record_id;
  -- Le coût doit appartenir au MÊME compte et à la MÊME génération (vérifié avant tout autre contrôle).
  IF NOT FOUND OR c.owner_id <> NEW.owner_id OR c.request_id <> NEW.request_id THEN
    RAISE EXCEPTION 'refund_records : coût introuvable pour ce compte et cette génération' USING ERRCODE = '23503', CONSTRAINT = 'refund_records_cost_fk';
  END IF;
  IF c.type <> 'actual' OR c.amount IS NULL THEN
    RAISE EXCEPTION 'refund_records : seul un coût réel chiffré peut être remboursé' USING ERRCODE = '23514', CONSTRAINT = 'refund_records_cost_kind';
  END IF;
  IF c.currency <> NEW.currency THEN
    RAISE EXCEPTION 'refund_records : devise différente du coût' USING ERRCODE = '23514', CONSTRAINT = 'refund_records_cost_currency';
  END IF;
  IF NEW.amount IS NOT NULL AND NEW.amount > c.amount THEN
    RAISE EXCEPTION 'refund_records : remboursement supérieur au coût' USING ERRCODE = '23514', CONSTRAINT = 'refund_records_not_above_cost';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(NEW.cost_record_id::text));
  SELECT status INTO last_status FROM refund_records WHERE cost_record_id = NEW.cost_record_id ORDER BY seq DESC LIMIT 1;
  IF last_status IN ('confirmed', 'refused') THEN
    RAISE EXCEPTION 'refund_records : état final déjà enregistré' USING ERRCODE = '23514', CONSTRAINT = 'refund_records_final';
  END IF;
  IF last_status = 'unknown' AND NEW.status = 'unknown' THEN
    RAISE EXCEPTION 'refund_records : déjà en attente de confirmation' USING ERRCODE = '23514', CONSTRAINT = 'refund_records_final';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER refund_records_guard BEFORE INSERT ON refund_records FOR EACH ROW EXECUTE FUNCTION refund_records_guard();
--> statement-breakpoint
-- 2) Journal des remboursements : ni modification, ni suppression, ni vidage (même fonction que les coûts).
CREATE TRIGGER refund_records_append_only BEFORE UPDATE OR DELETE ON refund_records FOR EACH ROW EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
CREATE TRIGGER refund_records_no_truncate BEFORE TRUNCATE ON refund_records FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
