-- 0010 — Phase 4.6 : fiche vocale VERSIONNÉE et protégée (Character Vault).
-- Ajouts seuls : 1 table (character_voice_versions), 1 colonne NULL (character_voices.current_version_id),
-- 3 index uniques (clés composées), 4 clés étrangères, 4 déclencheurs. Aucune donnée existante modifiée :
-- les voix déjà saisies gardent leurs champs (notes libres) et n'ont simplement aucune version.
-- Ordre : les index uniques AVANT les clés étrangères qui s'y appuient.
CREATE TABLE "character_voice_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"voice_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"adapter_id" text NOT NULL,
	"model_id" text NOT NULL,
	"voice_key" text NOT NULL,
	"language" text NOT NULL,
	"accent" text,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"license" jsonb NOT NULL,
	"sample_asset_version_id" uuid,
	"based_on_version_id" uuid,
	"status" "reference_status" DEFAULT 'draft' NOT NULL,
	"note" text,
	"validated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "character_voice_versions_version" CHECK ("character_voice_versions"."version" >= 1),
	CONSTRAINT "character_voice_versions_validated_at" CHECK (("character_voice_versions"."status" = 'validated') = ("character_voice_versions"."validated_at" is not null)),
	CONSTRAINT "character_voice_versions_language" CHECK ("character_voice_versions"."language" ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
	CONSTRAINT "character_voice_versions_keys" CHECK (char_length("character_voice_versions"."adapter_id") between 1 and 64 and char_length("character_voice_versions"."model_id") between 1 and 128 and char_length("character_voice_versions"."voice_key") between 1 and 128),
	CONSTRAINT "character_voice_versions_note" CHECK ("character_voice_versions"."note" is null or char_length("character_voice_versions"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "character_voices" ADD COLUMN "current_version_id" uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX "character_voice_versions_uq" ON "character_voice_versions" USING btree ("voice_id","version");
--> statement-breakpoint
CREATE UNIQUE INDEX "character_voice_versions_id_voice_uq" ON "character_voice_versions" USING btree ("id","voice_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "character_voices_id_char_uq" ON "character_voices" USING btree ("id","character_id");
--> statement-breakpoint
ALTER TABLE "character_voice_versions" ADD CONSTRAINT "character_voice_versions_sample_asset_version_id_asset_versions_id_fk" FOREIGN KEY ("sample_asset_version_id") REFERENCES "public"."asset_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "character_voice_versions" ADD CONSTRAINT "character_voice_versions_voice_fk" FOREIGN KEY ("voice_id","character_id") REFERENCES "public"."character_voices"("id","character_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "character_voice_versions" ADD CONSTRAINT "character_voice_versions_based_on_fk" FOREIGN KEY ("based_on_version_id","voice_id") REFERENCES "public"."character_voice_versions"("id","voice_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "character_voice_versions_char_idx" ON "character_voice_versions" USING btree ("character_id");
--> statement-breakpoint
ALTER TABLE "character_voices" ADD CONSTRAINT "character_voices_current_same_voice_fk" FOREIGN KEY ("current_version_id","id") REFERENCES "public"."character_voice_versions"("id","voice_id") ON DELETE restrict ON UPDATE no action;

--> statement-breakpoint
-- Déclencheurs écrits à la main.
-- 1) Une version de voix ne se supprime jamais ; validée ou rejetée, elle ne change plus ; en brouillon, seuls
--    l'état, la date de validation, la note et l'échantillon peuvent changer (jamais la voix, le moteur ou les réglages).
CREATE FUNCTION character_voice_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'character_voice_versions : une version de voix ne se supprime jamais' USING ERRCODE = '23514', CONSTRAINT = 'character_voice_versions_frozen';
  END IF;
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'character_voice_versions : version de voix figée (créer une nouvelle version)' USING ERRCODE = '23514', CONSTRAINT = 'character_voice_versions_frozen';
  END IF;
  IF (NEW.voice_id, NEW.character_id, NEW.version, NEW.adapter_id, NEW.model_id, NEW.voice_key, NEW.language, NEW.accent, NEW.params, NEW.license, NEW.based_on_version_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.voice_id, OLD.character_id, OLD.version, OLD.adapter_id, OLD.model_id, OLD.voice_key, OLD.language, OLD.accent, OLD.params, OLD.license, OLD.based_on_version_id, OLD.created_at) THEN
    RAISE EXCEPTION 'character_voice_versions : le contenu d''une version ne se modifie pas (créer une nouvelle version)' USING ERRCODE = '23514', CONSTRAINT = 'character_voice_versions_frozen';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER character_voice_versions_guard BEFORE UPDATE OR DELETE ON character_voice_versions FOR EACH ROW EXECUTE FUNCTION character_voice_versions_guard();
--> statement-breakpoint
CREATE TRIGGER character_voice_versions_no_truncate BEFORE TRUNCATE ON character_voice_versions FOR EACH STATEMENT EXECUTE FUNCTION drama_append_only();
--> statement-breakpoint
-- 2) Fiche vocale : la version courante doit être VALIDÉE ; dès qu'une version est validée, les anciens champs
--    techniques (moteur, voix, débit, ton, réglages, échantillon) ne peuvent plus être modifiés en silence.
CREATE FUNCTION character_voices_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.current_version_id IS NOT NULL AND NEW.current_version_id IS DISTINCT FROM OLD.current_version_id THEN
    IF NOT EXISTS (SELECT 1 FROM character_voice_versions WHERE id = NEW.current_version_id AND voice_id = NEW.id AND status = 'validated') THEN
      RAISE EXCEPTION 'character_voices : la voix courante doit être une version validée de cette voix' USING ERRCODE = '23514', CONSTRAINT = 'character_voices_current_validated';
    END IF;
  END IF;
  IF OLD.current_version_id IS NOT NULL AND NEW.current_version_id IS NULL THEN
    RAISE EXCEPTION 'character_voices : une voix validée ne peut pas perdre sa version courante' USING ERRCODE = '23514', CONSTRAINT = 'character_voices_current_validated';
  END IF;
  IF EXISTS (SELECT 1 FROM character_voice_versions WHERE voice_id = OLD.id AND status = 'validated')
     AND (NEW.provider, NEW.provider_voice_id, NEW.speed, NEW.tone, NEW.settings, NEW.sample_asset_version_id, NEW.is_cloned)
         IS DISTINCT FROM (OLD.provider, OLD.provider_voice_id, OLD.speed, OLD.tone, OLD.settings, OLD.sample_asset_version_id, OLD.is_cloned) THEN
    RAISE EXCEPTION 'character_voices : voix validée — ses réglages ne se modifient plus (créer une nouvelle version)' USING ERRCODE = '23514', CONSTRAINT = 'character_voices_locked';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER character_voices_guard BEFORE UPDATE ON character_voices FOR EACH ROW EXECUTE FUNCTION character_voices_guard();
