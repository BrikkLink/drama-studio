#!/usr/bin/env bash
# =============================================================================
#  DRAMA STUDIO AI — installation complète sur Ubuntu 24.04 (ARM64 ou x86_64)
#  Idempotent : peut être relancé sans danger.
#
#  Variables (environnement ou /etc/drama-studio/install.conf) :
#    SETUP_CODE    (obligatoire à la 1re install) code pour créer le 1er compte
#    GITHUB_TOKEN  (si dépôt privé) jeton GitHub en lecture seule
#    REPO          (défaut BrikkLink/drama-studio)
#    BRANCH        (défaut main)
#    DOMAIN        (défaut : <ip-publique>.sslip.io)
# =============================================================================
set -Eeuo pipefail
trap 'echo "[drama] ERREUR ligne $LINENO : $BASH_COMMAND" >&2' ERR

log() { echo "[drama] $(date '+%F %T') $*"; }
[ "$(id -u)" -eq 0 ] || { echo "Lancer en root (sudo)"; exit 1; }

CONF_DIR=/etc/drama-studio
APP_DIR=/opt/drama-studio
DATA_DIR=/var/lib/drama-studio
NODE_MAJOR=22
mkdir -p "$CONF_DIR" && chmod 700 "$CONF_DIR"

# Mémorise les paramètres pour les mises à jour automatiques.
if [ -f "$CONF_DIR/install.conf" ]; then . "$CONF_DIR/install.conf"; fi
REPO="${REPO:-BrikkLink/drama-studio}"
BRANCH="${BRANCH:-main}"
GITHUB_TOKEN="${GITHUB_TOKEN:-}"
SETUP_CODE="${SETUP_CODE:-}"

detect_ip() {
  local ip=""
  for u in https://api.ipify.org https://ifconfig.me https://icanhazip.com; do
    ip=$(curl -fsS --max-time 8 "$u" 2>/dev/null | tr -d '[:space:]') || true
    [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && { echo "$ip"; return; }
  done
  return 1
}
if [ -z "${DOMAIN:-}" ]; then
  IP=$(detect_ip) || { echo "IP publique introuvable"; exit 1; }
  DOMAIN="$(echo "$IP" | tr . -).sslip.io"
fi

umask 077
cat > "$CONF_DIR/install.conf" <<CONF
REPO="$REPO"
BRANCH="$BRANCH"
GITHUB_TOKEN="$GITHUB_TOKEN"
SETUP_CODE="$SETUP_CODE"
DOMAIN="$DOMAIN"
CONF
umask 022
log "Domaine : https://$DOMAIN"

# ---------- Paquets système ----------
log "Paquets système"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q --no-install-recommends \
  ca-certificates curl git ffmpeg postgresql caddy iptables-persistent openssl xz-utils restic rclone

# ---------- Node.js (archive officielle, vérifiée par SHA-256) ----------
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  log "Installation de Node.js $NODE_MAJOR"
  case "$(uname -m)" in aarch64|arm64) ARCH=arm64 ;; x86_64) ARCH=x64 ;; *) echo "Architecture non gérée"; exit 1 ;; esac
  BASE="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  TMP=$(mktemp -d)
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  FILE=$(grep -oE "node-v[0-9.]+-linux-${ARCH}\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c -)
  rm -rf /usr/local/lib/nodejs && mkdir -p /usr/local/lib/nodejs
  tar -xJf "$TMP/$FILE" -C /usr/local/lib/nodejs --strip-components=1
  for b in node npm npx corepack; do ln -sf /usr/local/lib/nodejs/bin/$b /usr/local/bin/$b; done
  rm -rf "$TMP"
fi
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
corepack enable --install-directory /usr/local/bin

# ---------- Utilisateur et dossiers ----------
id drama >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin drama
mkdir -p "$APP_DIR/releases" "$DATA_DIR/storage" "$DATA_DIR/backups"
chown -R drama:drama "$DATA_DIR"
chmod 750 "$DATA_DIR"

# ---------- PostgreSQL ----------
if [ ! -f "$CONF_DIR/db.secret" ]; then
  log "Création de la base de données"
  umask 077; openssl rand -hex 24 > "$CONF_DIR/db.secret"; umask 022
  DBPW=$(cat "$CONF_DIR/db.secret")
  systemctl enable --now postgresql 2>/dev/null || pg_ctlcluster 16 main start || true
  sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'drama') THEN CREATE ROLE drama LOGIN; END IF;
END \$\$;
ALTER ROLE drama WITH PASSWORD '$DBPW';
SQL
  sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='drama_studio'" | grep -q 1 \
    || sudo -u postgres createdb -O drama drama_studio
fi
DBPW=$(cat "$CONF_DIR/db.secret")

# Durcissement (rejoué à chaque installation) : aucune connexion par défaut,
# seul le compte de l'application accède à sa base ; aucun droit d'administration.
sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<'SQL'
ALTER ROLE drama NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
REVOKE CONNECT, TEMPORARY ON DATABASE drama_studio FROM PUBLIC;
GRANT  CONNECT, TEMPORARY ON DATABASE drama_studio TO drama;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
-- Les journaux de PostgreSQL ne contiennent jamais les VALEURS des requêtes (emails, chiffrés…),
-- même si la journalisation des requêtes lentes est activée un jour.
ALTER SYSTEM SET log_parameter_max_length = 0;
ALTER SYSTEM SET log_parameter_max_length_on_error = 0;
SELECT pg_reload_conf();
SQL

# ---------- Configuration de l'API ----------
umask 077
cat > "$CONF_DIR/api.env" <<ENV
NODE_ENV=production
DATABASE_URL=postgresql://drama:$DBPW@127.0.0.1:5432/drama_studio
STORAGE_DIR=$DATA_DIR/storage
WEB_ORIGIN=https://$DOMAIN
RP_ID=$DOMAIN
API_HOST=127.0.0.1
API_PORT=3001
ALLOW_REGISTRATION=false
MAX_IMAGE_MB=50
MAX_AUDIO_MB=300
MAX_VIDEO_MB=2048
CREDENTIALS_KEYRING_FILE=$CONF_DIR/credentials.keys
ENV
[ -n "$SETUP_CODE" ] && echo "SETUP_CODE=$SETUP_CODE" >> "$CONF_DIR/api.env"
umask 022
chown root:drama "$CONF_DIR/api.env" && chmod 640 "$CONF_DIR/api.env"
chown root:drama "$CONF_DIR" && chmod 750 "$CONF_DIR"
chmod 600 "$CONF_DIR/install.conf" "$CONF_DIR/db.secret"

# ---------- Trousseau des clés maîtresses (chiffrement des clés API fournisseurs) ----------
# Généré une seule fois, JAMAIS écrasé (une réinstallation ne doit pas rendre les clés API illisibles).
# Volontairement hors de api.env (réécrit à chaque installation) et hors des sauvegardes :
# une sauvegarde volée ne contient que du chiffré. À recopier en lieu sûr comme backup.secret.
if [ ! -s "$CONF_DIR/credentials.keys" ]; then
  umask 077
  { echo "# Clés maîtresses DRAMA STUDIO AI — ne jamais partager, ne jamais versionner"
    echo "v1=$(openssl rand -base64 32)"
    echo "active=v1"; } > "$CONF_DIR/credentials.keys"
  umask 022
  log "Trousseau des clés maîtresses créé : $CONF_DIR/credentials.keys (à recopier en lieu sûr)"
fi
chown root:drama "$CONF_DIR/credentials.keys" && chmod 640 "$CONF_DIR/credentials.keys"

# ---------- Sauvegardes ----------
# Mot de passe de chiffrement des sauvegardes : généré une seule fois, JAMAIS écrasé.
# Sans lui, les sauvegardes sont illisibles : il doit être recopié hors de la machine.
if [ ! -s "$CONF_DIR/backup.secret" ]; then
  umask 077; openssl rand -base64 32 > "$CONF_DIR/backup.secret"; umask 022
  log "Mot de passe de sauvegarde créé : $CONF_DIR/backup.secret (à recopier en lieu sûr)"
fi
chmod 600 "$CONF_DIR/backup.secret"
if [ ! -f "$CONF_DIR/backup.env" ]; then
  cat > "$CONF_DIR/backup.env" <<'BENV'
# Copie hors machine (obligatoire en production). Exemples :
#   REMOTE_REPO="rclone:gdrive:drama-studio-backups"         (Google Drive via rclone)
#   REMOTE_REPO="b2:nom-du-bucket:drama-studio"              (Backblaze B2 ; + B2_ACCOUNT_ID / B2_ACCOUNT_KEY)
#   REMOTE_REPO="s3:https://<namespace>.compat.objectstorage.<region>.oraclecloud.com/<bucket>"
#                                                            (Oracle Object Storage ; + AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY)
REMOTE_REPO=""
# RCLONE_CONFIG=/etc/drama-studio/rclone.conf
BENV
  chmod 600 "$CONF_DIR/backup.env"
fi
mkdir -p "$DATA_DIR/backups" && chmod 700 "$DATA_DIR/backups"

# ---------- Pare-feu de la VM (les images Oracle bloquent tout sauf SSH) ----------
log "Pare-feu : ouverture 80/443"
for port in 80 443; do
  iptables -C INPUT -p tcp --dport $port -m conntrack --ctstate NEW -j ACCEPT 2>/dev/null \
    || iptables -I INPUT 1 -p tcp --dport $port -m conntrack --ctstate NEW -j ACCEPT
done
netfilter-persistent save >/dev/null 2>&1 || true

# ---------- Mémoire d'échange (sécurité pour les builds) ----------
if [ ! -f /swapfile ] && [ -d /run/systemd/system ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# ---------- Services ----------
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
install -m 755 "$SRC/update.sh" /usr/local/sbin/drama-update
install -m 755 "$SRC/backup.sh" /usr/local/sbin/drama-backup
install -m 755 "$SRC/restore.sh" /usr/local/sbin/drama-restore
install -m 755 "$SRC/credentials.sh" /usr/local/sbin/drama-credentials
sed "s/__DOMAIN__/$DOMAIN/g" "$SRC/Caddyfile" > /etc/caddy/Caddyfile
if [ -d /run/systemd/system ]; then
  install -m 644 "$SRC"/systemd/*.service "$SRC"/systemd/*.timer /etc/systemd/system/
  systemctl daemon-reload
fi

# ---------- Première version de l'application ----------
log "Déploiement de l'application"
/usr/local/sbin/drama-update --force

if [ -d /run/systemd/system ]; then
  systemctl enable --now drama-update.timer drama-backup.timer
  systemctl enable caddy && systemctl reload-or-restart caddy
fi

log "Installation terminée → https://$DOMAIN"
