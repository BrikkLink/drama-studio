# Démarre une pile de test isolée (base de test, stockage temporaire) pour les tests navigateur.
set -e
. /home/claude/.drama-test.env
# Base DÉDIÉE aux tests navigateur (correctif 4.4 bis) : jamais la même que les tests backend, sinon le moteur de ce
# serveur (GENERATION_WORKER actif) traiterait les générations des tests backend avec un autre trousseau.
E2E_DATABASE_URL="${TEST_DATABASE_URL%/*}/drama_studio_e2e"
for pid in $(pgrep -f "dist/server.js"); do grep -qz "^API_PORT=3002$" /proc/$pid/environ 2>/dev/null && kill $pid; done; true
pkill -f "vite.js preview" 2>/dev/null || true
pkill -f "fake_servers.mts" 2>/dev/null || true
# Correctif 4.4 bis : attendre que l'ancien serveur ait VRAIMENT quitté et libéré ses ports (sinon le nouveau
# échoue à s'attacher au port et l'ancien, branché sur une base recréée, répond à sa place).
portsfree() { python3 -c "
import socket,sys
for p in (3002,4173,4555,4556,4557):
    s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try: s.bind(('127.0.0.1',p))
    except OSError: sys.exit(1)
    finally: s.close()
"; }
for i in $(seq 1 100); do portsfree && break; sleep 0.2; done
portsfree || { echo "ports encore occupés" >&2; exit 1; }
psql "$E2E_DATABASE_URL" -q -c "drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;"
DATABASE_URL="$E2E_DATABASE_URL" node /home/claude/drama-studio/packages/database/dist/migrate.js
rm -rf /tmp/e2e/storage && mkdir -p /tmp/e2e/storage
# Phase 4.6 : moteurs vocaux servis par le FAUX exécutable (aucun modèle réel).
EXTRA="VOICE_RUNNERS=kokoro=/home/claude/drama-studio/apps/backend/test/fake-voice-runner.mjs,piper=/home/claude/drama-studio/apps/backend/test/fake-voice-runner.mjs VOICE_TIMEOUT_SEC=1"
if [ -n "$E2E_REAL_FAKES" ]; then
  (cd /home/claude/drama-studio && nohup npx tsx tests/e2e/fake_servers.mts 4555 4556 4557 > /tmp/e2e/fakes.log 2>&1 < /dev/null &)
  sleep 2
  EXTRA="$EXTRA REAL_PROVIDERS=cloudflare,huggingface,pixverse PROVIDER_ENDPOINT_OVERRIDES=cloudflare=http://127.0.0.1:4555,huggingface=http://127.0.0.1:4556,pixverse=http://127.0.0.1:4557 PROVIDER_TIMEOUT_MS=3000 GENERATION_SUBMIT_TIMEOUT_MS=2000 PROVIDER_MIN_POLL_SEC=0 GENERATION_POLL_MS=500"
fi
# Relances rapides (parcours lip sync) : délais progressifs de 1,5 s au lieu de 30 s, interrogation toutes les 0,5 s.
if [ -n "$E2E_FAST_RETRY" ]; then EXTRA="$EXTRA GENERATION_BACKOFF_MS=1500,3000 GENERATION_POLL_MS=500"; fi
cd /home/claude/drama-studio/apps/backend
env $EXTRA NODE_ENV=development DATABASE_URL="$E2E_DATABASE_URL" STORAGE_DIR=/tmp/e2e/storage WEB_ORIGIN=http://localhost:4173 \
  CREDENTIALS_KEYRING="${E2E_KEYRING:-v1=$(openssl rand -base64 32)}" SETUP_CODE=code-e2e-1234 API_PORT=3002 nohup node --import /home/claude/drama-studio/apps/backend/test/network-guard.mjs dist/server.js > /tmp/e2e/api.log 2>&1 < /dev/null &
APIPID=$!
cd /home/claude/drama-studio/apps/web && API_PROXY=http://localhost:3002 nohup npx vite preview --port 4173 --strictPort > /tmp/e2e/web.log 2>&1 < /dev/null &
for i in $(seq 1 60); do curl -fsS localhost:3002/api/health >/dev/null 2>&1 && break; sleep 0.25; done
# Le serveur qui répond est bien celui qu'on vient de lancer (seul processus API vivant)
kill -0 $APIPID 2>/dev/null || { echo "le nouveau serveur n'a pas démarré" >&2; tail -5 /tmp/e2e/api.log >&2; exit 1; }
[ "$(for p in $(pgrep -f dist/server.js); do grep -qz '^API_PORT=3002$' /proc/$p/environ 2>/dev/null && echo $p; done)" = "$APIPID" ] || { echo "plusieurs serveurs API" >&2; exit 1; }
for i in $(seq 1 60); do curl -fsS localhost:4173/ >/dev/null 2>&1 && break; sleep 0.25; done
curl -fsS localhost:3002/api/health
