#!/usr/bin/env bash
# Sauvegarde quotidienne de la base (14 jours conservés). Les médias sont immuables
# et adressés par hash dans /var/lib/drama-studio/storage.
set -Eeuo pipefail
DIR=/var/lib/drama-studio/backups
STAMP=$(date +%F_%H%M)
sudo -u postgres pg_dump -Fc drama_studio > "$DIR/drama_studio_$STAMP.dump.tmp"
mv "$DIR/drama_studio_$STAMP.dump.tmp" "$DIR/drama_studio_$STAMP.dump"
chmod 600 "$DIR"/*.dump
find "$DIR" -name '*.dump' -mtime +14 -delete
echo "[drama-backup] $(date '+%F %T') sauvegarde OK ($STAMP)"
