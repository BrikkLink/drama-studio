#!/usr/bin/env bash
# Vérification système (root) : droits réels du trousseau tels qu'install.sh les crée.
# Rejoue l'extrait EXACT d'install.sh dans un dossier temporaire, puis teste les accès des comptes drama et nobody.
#   sudo bash tests/system/keyring_permissions.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "À lancer avec sudo" >&2; exit 1; }
id drama >/dev/null 2>&1 || { echo "Compte drama absent" >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; T="$(mktemp -d)"; chmod 755 "$T"
mkdir "$T/etc" && chown root:drama "$T/etc" && chmod 750 "$T/etc"
{ echo 'set -euo pipefail'; echo "CONF_DIR=$T/etc"; echo 'log(){ echo "[install] $*"; }'
  sed -n '/# ---------- Trousseau des clés maîtresses/,/^chown root:drama "\$CONF_DIR\/credentials.keys"/p' "$ROOT/deploy/install.sh"; } > "$T/snippet.sh"
F="$T/etc/credentials.keys"; CLI="node $ROOT/apps/backend/dist/cli/credentials.js"; ok=0; ko=0
pass() { echo "  OK   $1"; ok=$((ok+1)); }; failc() { echo "  ÉCHEC $1"; ko=$((ko+1)); }
expect_ok()   { if "${@:2}" >/dev/null 2>&1; then pass "$1"; else failc "$1"; fi; }
expect_fail() { if "${@:2}" >/dev/null 2>&1; then failc "$1"; else pass "$1"; fi; }
bash "$T/snippet.sh" >/dev/null; H=$(sha256sum "$F")
[ "$(stat -c '%U:%G %a' "$F")" = "root:drama 640" ] && pass "créé root:drama 640" || failc "droits à la création : $(stat -c '%U:%G %a' "$F")"
bash "$T/snippet.sh" >/dev/null; [ "$H" = "$(sha256sum "$F")" ] && pass "réinstallation : fichier non écrasé" || failc "fichier écrasé"
expect_ok   "drama lit le trousseau"              sudo -u drama env CREDENTIALS_KEYRING_FILE="$F" $CLI fingerprints
expect_fail "drama ne peut pas écrire"            sudo -u drama tee -a "$F" < /dev/null
expect_fail "drama ne peut pas créer de fichier"  sudo -u drama touch "$T/etc/x"
expect_fail "drama ne peut pas changer les droits" sudo -u drama chmod 666 "$F"
expect_fail "nobody ne peut pas lire"             sudo -u nobody cat "$F"
expect_fail "nobody ne peut pas lister le dossier" sudo -u nobody ls "$T/etc"
expect_fail "l'outil refuse sous nobody"          sudo -u nobody env CREDENTIALS_KEYRING_FILE="$F" $CLI fingerprints
[ "$(stat -c '%U:%G %a' "$F")" = "root:drama 640" ] && [ "$H" = "$(sha256sum "$F")" ] && pass "droits et contenu inchangés à la fin" || failc "droits ou contenu modifiés"
echo "Résultat : $ok OK, $ko échec(s). Dossier de test laissé en place : $T"
[ "$ko" = 0 ]
