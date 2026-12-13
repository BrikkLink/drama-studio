#!/usr/bin/env bash
# Vérification système : interruption brutale (kill -9) d'une rotation de clé maîtresse, puis reprise.
# À lancer UNIQUEMENT sur une base jetable (jamais la production) :
#   DATABASE_URL=postgresql://…/base_jetable bash tests/system/rotation_interrupt.sh [N=600]
# Prérequis : base migrée, backend compilé (pnpm build). Les clés maîtresses sont générées ici, en mémoire.
set -euo pipefail
N="${1:-600}"; ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT/apps/backend"
case "$DATABASE_URL" in *drama_studio\?*|*/drama_studio) echo "Refus : base de production" >&2; exit 1 ;; esac
V1=$(openssl rand -base64 32); V2=$(openssl rand -base64 32)
CHECK() { KR="$1" node "$ROOT/tests/system/rotation_check.mjs" check; }
KR="v1=$V1" node "$ROOT/tests/system/rotation_check.mjs" seed "$N"
export CREDENTIALS_KEYRING="v1=$V1;v2=$V2;active=v2"
v2count() { psql "$DATABASE_URL" -Atc "select count(*) from provider_credentials c join users u on u.id=c.user_id where u.email like 'rot%' and c.revoked_at is null and c.key_version='v2'"; }
node dist/cli/credentials.js rotate > /dev/null 2>&1 & P=$!
for _ in $(seq 1 500); do [ "$(v2count)" -ge $((N/10)) ] && break; sleep 0.02; done
kill -9 "$P"; wait "$P" 2>/dev/null || true
echo "Interrompue à $(v2count)/$N lignes en v2."
CHECK "$CREDENTIALS_KEYRING"
node dist/cli/credentials.js rotate || true
CHECK "$CREDENTIALS_KEYRING"
echo "Lecture avec la seule clé v2 :"; CHECK "v2=$V2"
