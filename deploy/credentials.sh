#!/usr/bin/env bash
# drama-credentials — administration du trousseau des clés maîtresses (rotation, vérification, récupération).
# Ne lance aucune génération, n'appelle aucun fournisseur, n'affiche jamais une clé.
#   drama-credentials status | verify | new-key | rotate | retire <vN> | mark-lost <vN> --confirm
# Procédure complète : docs/RECOVERY.md (section « Clés API des fournisseurs »).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "À lancer avec sudo" >&2; exit 1; }
set -a; . /etc/drama-studio/api.env; set +a
cd /opt/drama-studio/current/apps/backend
exec /usr/local/bin/node dist/cli/credentials.js "$@"
