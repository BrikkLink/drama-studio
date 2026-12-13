#!/usr/bin/env bash
# =============================================================================
#  DRAMA STUDIO AI — sauvegarde complète : base de données + tous les médias.
#
#  - Sauvegarde chiffrée (restic), incrémentale, dédupliquée.
#  - Dépôt local + dépôt distant (hors de la machine) si REMOTE_REPO est défini.
#  - Manifeste d'intégrité : liste de chaque fichier média attendu avec son SHA-256.
#  - Ordre garanti : la base est exportée AVANT les fichiers. Comme un fichier est
#    toujours écrit avant sa ligne en base, tout fichier cité par l'export est présent.
#
#  Configuration : /etc/drama-studio/backup.env (facultatif), variables surchargeables.
# =============================================================================
set -Eeuo pipefail
trap 'echo "[drama-backup] ERREUR ligne $LINENO : $BASH_COMMAND" >&2' ERR

[ -f /etc/drama-studio/backup.env ] && . /etc/drama-studio/backup.env
DB_NAME="${DB_NAME:-drama_studio}"
STORAGE_DIR="${STORAGE_DIR:-/var/lib/drama-studio/storage}"
BACKUP_DIR="${BACKUP_DIR:-/var/lib/drama-studio/backups}"
LOCAL_REPO="${LOCAL_REPO:-$BACKUP_DIR/restic}"
REMOTE_REPO="${REMOTE_REPO:-}"
export RESTIC_PASSWORD_FILE="${RESTIC_PASSWORD_FILE:-/etc/drama-studio/backup.secret}"
KEEP="${KEEP:---keep-daily 14 --keep-weekly 8 --keep-monthly 6}"
CHECK_SUBSET="${CHECK_SUBSET:-10%}"
PG_AS="${PG_AS:-sudo -u postgres}"

log() { echo "[drama-backup] $(date '+%F %T') $*"; }
exec 9>"${LOCK_FILE:-/run/drama-backup.lock}"; flock -n 9 || { log "Sauvegarde déjà en cours"; exit 0; }

[ -s "$RESTIC_PASSWORD_FILE" ] || { echo "Mot de passe de sauvegarde introuvable : $RESTIC_PASSWORD_FILE"; exit 1; }
WORK="$BACKUP_DIR/staging"
rm -rf "$WORK" && mkdir -p "$WORK/db"
chmod 700 "$BACKUP_DIR" "$WORK"

# 1. Base de données
log "Export de la base $DB_NAME"
$PG_AS pg_dump -Fc "$DB_NAME" > "$WORK/db/$DB_NAME.dump"

# 2. Manifeste d'intégrité des médias
log "Manifeste des médias"
$PG_AS psql -d "$DB_NAME" -v ON_ERROR_STOP=1 -qAt \
  -c "copy (select id, sha256, storage_key, size_bytes from asset_versions order by created_at) to stdout with csv" \
  > "$WORK/manifest.csv"
TOTAL=$(wc -l < "$WORK/manifest.csv")
MISSING=0
while IFS=, read -r _id _sha key _size; do
  [ -f "$STORAGE_DIR/$key" ] || { MISSING=$((MISSING+1)); log "MANQUANT avant sauvegarde : $key"; }
done < "$WORK/manifest.csv"
[ "$MISSING" -eq 0 ] || { log "ÉCHEC : $MISSING fichier(s) média manquant(s) sur le disque"; exit 2; }
printf '{"created_at":"%s","database":"%s","media_files":%s}\n' "$(date -u +%FT%TZ)" "$DB_NAME" "$TOTAL" > "$WORK/info.json"

backup_to() {
  local repo="$1" label="$2"
  restic -r "$repo" cat config >/dev/null 2>&1 || { log "Initialisation du dépôt $label"; restic -r "$repo" init >/dev/null; }
  log "Envoi vers le dépôt $label"
  # --no-scan : pas de pré-comptage ; les chemins sont relatifs pour une restauration simple.
  (cd / && restic -r "$repo" backup --no-scan --tag drama-studio --host drama-studio \
     "${WORK#/}" "${STORAGE_DIR#/}/blobs" >/dev/null)
  restic -r "$repo" forget --tag drama-studio $KEEP --prune >/dev/null
  if [ "$(date +%u)" = "7" ] || [ -n "${FORCE_CHECK:-}" ]; then
    log "Vérification du dépôt $label (lecture de $CHECK_SUBSET des données)"
    restic -r "$repo" check --read-data-subset="$CHECK_SUBSET" >/dev/null
  fi
  restic -r "$repo" snapshots --tag drama-studio --latest 1 --json | head -c 4000 > "$BACKUP_DIR/last-$label.json"
}

backup_to "$LOCAL_REPO" local
if [ -n "$REMOTE_REPO" ]; then
  backup_to "$REMOTE_REPO" distant
else
  log "ATTENTION : aucun dépôt distant configuré (REMOTE_REPO) — copie hors machine absente"
fi

rm -rf "$WORK"
log "Sauvegarde OK : base + $TOTAL fichier(s) média"
