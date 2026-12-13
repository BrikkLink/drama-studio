-- Migration 0004 (phase 4.1, Provider Hub) : uniquement des AJOUTS (3 types, 3 tables). Aucune table existante modifiée.
-- Ordre ajusté : les index uniques (dont (id, user_id)) sont créés AVANT la clé étrangère composée qui les utilise.
CREATE TYPE "public"."credential_revoke_reason" AS ENUM('replaced', 'revoked_by_user', 'master_key_lost');
--> statement-breakpoint
CREATE TYPE "public"."generation_kind" AS ENUM('image', 'video', 'voice');
--> statement-breakpoint
CREATE TYPE "public"."provider_account_status" AS ENUM('not_configured', 'active', 'error', 'quota_exhausted');
--> statement-breakpoint
CREATE TABLE "provider_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"adapter_id" text NOT NULL,
	"status" "provider_account_status" DEFAULT 'not_configured' NOT NULL,
	"last_error_code" text,
	"last_check_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_accounts_adapter_format" CHECK ("provider_accounts"."adapter_id" ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
	CONSTRAINT "provider_accounts_error_has_code" CHECK ("provider_accounts"."status" <> 'error' or "provider_accounts"."last_error_code" is not null)
);
--> statement-breakpoint
CREATE TABLE "provider_credentials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"key_version" text NOT NULL,
	"key_fingerprint" char(16) NOT NULL,
	"ciphertext" "bytea",
	"iv" "bytea",
	"auth_tag" "bytea",
	"last4" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reencrypted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" "credential_revoke_reason",
	CONSTRAINT "provider_credentials_active_has_secret" CHECK ("provider_credentials"."revoked_at" is not null or ("provider_credentials"."ciphertext" is not null and "provider_credentials"."iv" is not null and "provider_credentials"."auth_tag" is not null)),
	CONSTRAINT "provider_credentials_revoked_is_wiped" CHECK ("provider_credentials"."revoked_at" is null or ("provider_credentials"."ciphertext" is null and "provider_credentials"."iv" is null and "provider_credentials"."auth_tag" is null and "provider_credentials"."revoke_reason" is not null)),
	CONSTRAINT "provider_credentials_iv_len" CHECK ("provider_credentials"."iv" is null or octet_length("provider_credentials"."iv") = 12),
	CONSTRAINT "provider_credentials_tag_len" CHECK ("provider_credentials"."auth_tag" is null or octet_length("provider_credentials"."auth_tag") = 16),
	CONSTRAINT "provider_credentials_last4_len" CHECK (char_length("provider_credentials"."last4") between 1 and 4),
	CONSTRAINT "provider_credentials_key_version_format" CHECK ("provider_credentials"."key_version" ~ '^v[0-9]{1,4}$')
);
--> statement-breakpoint
CREATE TABLE "provider_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"adapter_id" text NOT NULL,
	"model_id" text NOT NULL,
	"kind" "generation_kind" NOT NULL,
	"label" text NOT NULL,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pricing" jsonb,
	"available" boolean DEFAULT true NOT NULL,
	"is_simulated" boolean DEFAULT false NOT NULL,
	"docs_url" text,
	"verified_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "provider_accounts_user_adapter_uq" ON "provider_accounts" USING btree ("user_id","adapter_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "provider_accounts_id_user_uq" ON "provider_accounts" USING btree ("id","user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "provider_credentials_one_active" ON "provider_credentials" USING btree ("account_id") WHERE "provider_credentials"."revoked_at" is null;
--> statement-breakpoint
CREATE INDEX "provider_credentials_key_version_idx" ON "provider_credentials" USING btree ("key_version");
--> statement-breakpoint
CREATE UNIQUE INDEX "provider_models_adapter_model_uq" ON "provider_models" USING btree ("adapter_id","model_id");
--> statement-breakpoint
CREATE INDEX "provider_models_kind_idx" ON "provider_models" USING btree ("kind","available");
--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD CONSTRAINT "provider_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "provider_credentials" ADD CONSTRAINT "provider_credentials_account_same_user_fk" FOREIGN KEY ("account_id","user_id") REFERENCES "public"."provider_accounts"("id","user_id") ON DELETE restrict ON UPDATE no action;
