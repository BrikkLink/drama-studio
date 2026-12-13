#!/usr/bin/env bash
# =============================================================================
#  DRAMA STUDIO AI — restauration d'une sauvegarde + vérification d'intégrité.
#
#  Par défaut, restaure dans un environnement ISOLÉ (nouvelle base, nouveau dossier).
#  Restaurer sur la production exige --production ET une confirmation tapée.
#
#  Usage :
#    restore.sh --repo <dépôt restic> --target-db <base> --target-storage <dossier> \
#               --owner <rôle propriétaire> [--snapshot latest] [--production]
#    restore.sh --verify-only --target-db <base> --target-storage <dossier>
#
#  Codes de sortie : 0 = restauration vérifiée ; 3 = intégrité KO ; autre = erreur.
# =============================================================================
set -Eeuo pipefail
trap 'echo "[drama-restore] ERREUR ligne $LINENO : $BASH_COMMAND" >&2' ERR
log() { echo "[drama-restore] $(date '+%F %T') $*"; }

[ -f /etc/drama-studio/backup.env ] && . /etc/drama-studio/backup.env
export RESTIC_PASSWORD_FILE="${RESTIC_PASSWORD_FILE:-/etc/drama-studio/backup.secret}"
PG_AS="${PG_AS:-sudo -u postgres}"
PROD_DB="drama_studio"
PROD_STORAGE="/var/lib/drama-studio/storage"

REPO="" ; SNAP="latest" ; TDB="" ; TSTORE="" ; OWNER="" ; PRODUCTION=0 ; VERIFY_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="$2"; shift 2 ;;
    --snapshot) SNAP="$2"; shift 2 ;;
    --target-db) TDB="$2"; shift 2 ;;
    --target-storage) TSTORE="$2"; shift 2 ;;
    --owner) OWNER="$2"; shift 2 ;;
    --production) PRODUCTION=1; shift ;;
    --verify-only) VERIFY_ONLY=1; shift ;;
    *) echo "Option inconnue : $1"; exit 1 ;;
  esac
done
[ -n "$TDB" ] && [ -n "$TSTORE" ] || { echo "--target-db et --target-storage sont obligatoires"; exit 1; }
[[ "$TDB" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "Nom de base invalide"; exit 1; }
TSTORE="$(realpath -m "$TSTORE")"

# ---------- Garde-fou production ----------
if [ "$VERIFY_ONLY" -eq 0 ] && { [ "$TDB" = "$PROD_DB" ] || [ "$TSTORE" = "$PROD_STORAGE" ]; }; then
  if [ "$PRODUCTION" -ne 1 ]; then
    echo "REFUS : la cible est la PRODUCTION. Restaure d'abord dans un environnement isolé."; exit 1
  fi
  read -r -p "Tape exactement RESTAURER-LA-PRODUCTION pour continuer : " ans
  [ "$ans" = "RESTAURER-LA-PRODUCTION" ] || { echo "Annulé."; exit 1; }
fi

verify() {
  local db="$1" store="$2" bad=0 n=0
  log "Vérification : chaque fichier cité par la base existe, a la bonne taille et le bon SHA-256"
  while IFS=, read -r id sha key size; do
    n=$((n+1)); f="$store/$key"
    if [ ! -f "$f" ]; then log "MANQUANT  $key (version $id)"; bad=$((bad+1)); continue; fi
    [ "$(stat -c %s "$f")" = "$size" ] || { log "TAILLE KO $key"; bad=$((bad+1)); continue; }
    [ "$(sha256sum "$f" | cut -d' ' -f1)" = "$sha" ] || { log "SHA KO    $key"; bad=$((bad+1)); }
  done < <($PG_AS psql -d "$db" -v ON_ERROR_STOP=1 -qAt -c "copy (select id, sha256, storage_key, size_bytes from asset_versions) to stdout with csv")

  # Toute colonne de la base qui pointe vers un fichier média doit pointer vers une version vérifiée.
  local orphans
  orphans=$($PG_AS psql -d "$db" -v ON_ERROR_STOP=1 -qAt <<'SQL'
with refs as (
  select kcu.table_name, kcu.column_name
  from information_schema.referential_constraints rc
  join information_schema.key_column_usage kcu on kcu.constraint_name = rc.constraint_name
  join information_schema.constraint_column_usage ccu on ccu.constraint_name = rc.unique_constraint_name
  where ccu.table_name = 'asset_versions' and ccu.column_name = 'id' and kcu.table_schema = 'public'
)
select string_agg(table_name || '.' || column_name, ',') from refs;
SQL
)
  local refcount=0 refbad=0
  IFS=',' read -ra cols <<< "${orphans:-}"
  for tc in "${cols[@]}"; do
    [ -n "$tc" ] || continue
    t="${tc%%.*}"; c="${tc#*.}"
    cnt=$($PG_AS psql -d "$db" -qAt -c "select count(*) from \"$t\" where \"$c\" is not null")
    miss=$($PG_AS psql -d "$db" -qAt -c "select count(*) from \"$t\" x left join asset_versions av on av.id = x.\"$c\" where x.\"$c\" is not null and av.id is null")
    log "Références $t.$c : $cnt lien(s), $miss cassé(s)"
    refcount=$((refcount+cnt)); refbad=$((refbad+miss))
  done
  log "Bilan : $n fichier(s) vérifié(s), $bad problème(s) ; $refcount référence(s) vers des médias, $refbad cassée(s)"
  [ "$bad" -eq 0 ] && [ "$refbad" -eq 0 ]
}

if [ "$VERIFY_ONLY" -eq 1 ]; then
  verify "$TDB" "$TSTORE" && { log "INTÉGRITÉ OK"; exit 0; } || { log "INTÉGRITÉ KO"; exit 3; }
fi

[ -n "$REPO" ] && [ -n "$OWNER" ] || { echo "--repo et --owner sont obligatoires"; exit 1; }
[[ "$OWNER" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "Nom de rôle invalide"; exit 1; }

# Refuse d'écraser une base ou un dossier existants (hors production confirmée).
if [ "$PRODUCTION" -ne 1 ]; then
  if $PG_AS psql -qAt -d postgres -c "select 1 from pg_database where datname='$TDB'" | grep -q 1; then
    echo "REFUS : la base $TDB existe déjà"; exit 1
  fi
  if [ -e "$TSTORE" ] && [ -n "$(ls -A "$TSTORE" 2>/dev/null)" ]; then echo "REFUS : $TSTORE n'est pas vide"; exit 1; fi
fi

TMP=$(mktemp -d /tmp/drama-restore.XXXXXX)
trap 'rm -rf "$TMP"' EXIT
log "Extraction de la sauvegarde ($SNAP) depuis $REPO"
restic -r "$REPO" restore "$SNAP" --tag drama-studio --target "$TMP" >/dev/null
DUMP=$(find "$TMP" -path '*/staging/db/*.dump' | head -1)
BLOBS=$(find "$TMP" -type d -name blobs -path '*/storage/blobs' | head -1)
[ -f "$DUMP" ] || { echo "Export de base introuvable dans la sauvegarde"; exit 1; }

log "Création de la base $TDB (propriétaire $OWNER, connexion réservée à ce rôle)"
if [ "$PRODUCTION" -eq 1 ]; then $PG_AS dropdb --if-exists "$TDB"; fi
$PG_AS createdb -O "$OWNER" "$TDB"
$PG_AS psql -q -d postgres -c "REVOKE CONNECT, TEMPORARY ON DATABASE \"$TDB\" FROM PUBLIC; GRANT CONNECT, TEMPORARY ON DATABASE \"$TDB\" TO \"$OWNER\";"
$PG_AS psql -q -d "$TDB" -c "ALTER SCHEMA public OWNER TO \"$OWNER\";"
# L'export est transmis par flux : le dossier temporaire reste illisible pour les autres comptes.
$PG_AS pg_restore --no-owner --no-privileges --role="$OWNER" --exit-on-error -d "$TDB" < "$DUMP"

log "Copie des médias vers $TSTORE"
mkdir -p "$TSTORE"
if [ -n "$BLOBS" ]; then cp -a "$BLOBS" "$TSTORE/"; else mkdir -p "$TSTORE/blobs"; fi

if verify "$TDB" "$TSTORE"; then log "RESTAURATION VÉRIFIÉE : $TDB + $TSTORE"; else log "RESTAURATION INCOMPLÈTE (voir ci-dessus)"; exit 3; fi
