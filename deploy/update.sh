#!/usr/bin/env bash
# Met à jour DRAMA STUDIO AI si une nouvelle version existe sur GitHub.
# Chaque version est construite dans son propre dossier ; on ne bascule que si tout réussit
# (build + migrations + santé), sinon on revient automatiquement à la version précédente.
set -Eeuo pipefail
CONF_DIR=/etc/drama-studio
APP_DIR=/opt/drama-studio
. "$CONF_DIR/install.conf"
LOCK=/run/drama-update.lock
exec 9>"$LOCK"; flock -n 9 || { echo "Mise à jour déjà en cours"; exit 0; }
log() { echo "[drama-update] $(date '+%F %T') $*"; }
FORCE=${1:-}

if [ -n "$GITHUB_TOKEN" ]; then
  URL="https://x-access-token:${GITHUB_TOKEN}@github.com/${REPO}.git"
else
  URL="https://github.com/${REPO}.git"
fi
# Le jeton n'apparaît jamais dans les journaux.
REMOTE_SHA=$(git ls-remote "$URL" "refs/heads/$BRANCH" 2>/dev/null | cut -f1) || true
[ -n "$REMOTE_SHA" ] || { log "Dépôt injoignable"; exit 1; }
CURRENT_SHA=$(basename "$(readlink -f "$APP_DIR/current" 2>/dev/null || echo none)")
if [ "$REMOTE_SHA" = "$CURRENT_SHA" ] && [ "$FORCE" != "--force" ]; then exit 0; fi

REL="$APP_DIR/releases/$REMOTE_SHA"
log "Nouvelle version ${REMOTE_SHA:0:7}"
rm -rf "$REL.tmp"
git -c credential.helper= clone --quiet --depth 1 --branch "$BRANCH" "$URL" "$REL.tmp"
git -C "$REL.tmp" remote set-url origin "https://github.com/${REPO}.git"
rm -rf "$REL" && mv "$REL.tmp" "$REL"
chown -R drama:drama "$REL"

# Transmet un éventuel proxy réseau à l'utilisateur de service (sans effet s'il n'y en a pas).
AS_DRAMA=(sudo -u drama --preserve-env=HTTPS_PROXY,https_proxy,HTTP_PROXY,http_proxy,NO_PROXY,no_proxy,NODE_EXTRA_CA_CERTS,SSL_CERT_FILE)

log "Installation des dépendances et build"
cd "$REL"
"${AS_DRAMA[@]}" env HOME="$REL" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1 TURBO_TELEMETRY_DISABLED=1 pnpm install --frozen-lockfile --prod=false >/dev/null
"${AS_DRAMA[@]}" env HOME="$REL" TURBO_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 pnpm build >/dev/null

log "Migrations de la base"
set -a; . "$CONF_DIR/api.env"; set +a
"${AS_DRAMA[@]}" env DATABASE_URL="$DATABASE_URL" node packages/database/dist/migrate.js

PREV=$(readlink -f "$APP_DIR/current" 2>/dev/null || true)
ln -sfn "$REL" "$APP_DIR/current.new" && mv -T "$APP_DIR/current.new" "$APP_DIR/current"

restart() { if [ -d /run/systemd/system ]; then systemctl restart drama-api; fi; }
healthy() {
  for _ in $(seq 1 30); do
    curl -fsS --max-time 3 http://127.0.0.1:3001/api/health >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}

if [ -d /run/systemd/system ]; then
  restart
  if ! healthy; then
    log "ÉCHEC du démarrage : retour à la version précédente"
    if [ -n "$PREV" ] && [ -d "$PREV" ]; then ln -sfn "$PREV" "$APP_DIR/current"; restart; fi
    exit 1
  fi
  systemctl reload caddy 2>/dev/null || true
fi

# Garde les 3 dernières versions.
ls -1dt "$APP_DIR"/releases/*/ 2>/dev/null | tail -n +4 | xargs -r rm -rf
log "Version ${REMOTE_SHA:0:7} en ligne"
