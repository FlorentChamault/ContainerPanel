#!/usr/bin/env bash
# Met à jour ContainerPanel vers la dernière version publiée (tag git vX.Y.Z).
#
# Lancé en root :
#   - par le bouton « Mettre à jour » du panel : l'API écrit data/update/request,
#     containerpanel-update.path démarre alors containerpanel-update.service
#     (aucun sudo côté API : le service tourne avec NoNewPrivileges) ;
#   - ou à la main :  sudo scripts/update.sh            (dernière version)
#                     sudo scripts/update.sh v0.3.1     (version précise, retour arrière compris)
#
# Étapes : vérifications → fetch des tags → checkout du tag → pnpm install +
# build (en tant qu'utilisateur du service, pendant que l'ancienne version
# tourne encore) → arrêt de l'API → sauvegarde de la base → mise à jour des
# units systemd → redémarrage → contrôle de santé.
# Tout échec après le checkout remet en place le code précédent ; un échec
# après l'arrêt de l'API restaure aussi la base et les units.
#
# Suivi : data/update/status.json (lu par le panel) et data/update/update.log.
set -uo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "À lancer en root : sudo $0 $*" >&2
  exit 1
fi

SCRIPT_PATH="$(readlink -f "$0")"
INSTALL_DIR="${CP_INSTALL_DIR:-$(dirname "$(dirname "$SCRIPT_PATH")")}"

# `git checkout` réécrit ce fichier pendant que bash le lit (bash lit les
# scripts au fil de l'eau) : on s'exécute depuis une copie.
if [ -z "${CP_UPDATE_REEXEC:-}" ]; then
  COPY="$(mktemp --tmpdir containerpanel-update.XXXXXX)"
  cp "$SCRIPT_PATH" "$COPY"
  CP_UPDATE_REEXEC=1 CP_INSTALL_DIR="$INSTALL_DIR" exec bash "$COPY" "$@"
fi
SELF_COPY="$0"

SERVICE_USER="$(stat -c %U "$INSTALL_DIR")"
# Préfixe des units systemd (containerpanel-api.service, …) ; une autre valeur
# permet de faire tourner une seconde instance (ou une instance de test).
UNIT_PREFIX="${CP_UNIT_PREFIX:-containerpanel}"
API_UNIT="$UNIT_PREFIX-api.service"
STATE_DIR="$INSTALL_DIR/data/update"
BACKUP_DIR="$INSTALL_DIR/data/backups"
LOG_FILE="$STATE_DIR/update.log"
STATUS_FILE="$STATE_DIR/status.json"
KEEP_BACKUPS=5
HEALTH_TIMEOUT_S=60

mkdir -p "$STATE_DIR" "$BACKUP_DIR"
# Retiré tout de suite : tant qu'il existe, containerpanel-update.path relance le service.
rm -f "$STATE_DIR/request"
chown "$SERVICE_USER:" "$STATE_DIR" "$BACKUP_DIR"

exec 9>"$STATE_DIR/lock"
chown "$SERVICE_USER:" "$STATE_DIR/lock"
if ! flock -n 9; then
  echo "Une mise à jour est déjà en cours." >&2
  exit 1
fi

: >"$LOG_FILE"
chown "$SERVICE_USER:" "$LOG_FILE"
exec > >(tee -a "$LOG_FILE") 2>&1

TMP_UNITS="$(mktemp -d --tmpdir containerpanel-units.XXXXXX)"
trap 'rm -rf "$SELF_COPY" "$TMP_UNITS"' EXIT

log() { echo "[$(date +%H:%M:%S)] $*"; }

as_user() { sudo -u "$SERVICE_USER" -H -- "$@"; }
git_() {
  as_user env GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=15" \
    git -C "$INSTALL_DIR" "$@"
}

env_value() { # nom défaut : valeur lue dans .env (sans guillemets), ou défaut
  local v
  v="$(grep -E "^$1=" "$INSTALL_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//')"
  echo "${v:-$2}"
}

FROM_VERSION="$(node -p 'require(process.argv[1]).version' "$INSTALL_DIR/package.json" 2>/dev/null || echo "?")"
TARGET=""
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

write_status() { # état message
  local finished=""
  [ "$1" != "running" ] && finished="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  node -e '
    const [file, state, from, to, startedAt, finishedAt, message] = process.argv.slice(1);
    const fs = require("fs");
    fs.writeFileSync(file + ".tmp", JSON.stringify({ state, from, to: to || null, startedAt, finishedAt: finishedAt || null, message }) + "\n");
    fs.renameSync(file + ".tmp", file);
  ' "$STATUS_FILE" "$1" "v$FROM_VERSION" "$TARGET" "$STARTED_AT" "$finished" "$2"
  chown "$SERVICE_USER:" "$STATUS_FILE"
}

fail() { # message : échec sans rien avoir changé (ou après restauration réussie)
  log "ÉCHEC : $1"
  write_status failed "$1"
  exit 1
}

build() {
  # Sortie filtrée (progression de pnpm, liste des fichiers produits par Vite)
  # pour que le journal affiché dans le panel reste lisible.
  (cd "$INSTALL_DIR" && as_user pnpm install --frozen-lockfile && as_user pnpm build) 2>&1 |
    grep --line-buffered -vE 'Progress: resolved|dist/assets/|^\s*$'
  return "${PIPESTATUS[0]}"
}

# --- 1. Vérifications ---------------------------------------------------------
log "ContainerPanel v$FROM_VERSION dans $INSTALL_DIR (utilisateur $SERVICE_USER)"
write_status running "Vérifications…"

if [ -n "$(git_ status --porcelain --untracked-files=no)" ]; then
  fail "Des fichiers suivis par git ont été modifiés localement dans $INSTALL_DIR (voir « git status ») : mise à jour annulée pour ne pas les écraser."
fi

# --- 2. Versions disponibles -------------------------------------------------
ORIGIN_URL="$(git_ remote get-url origin 2>/dev/null || echo '?')"
log "Récupération des versions depuis $ORIGIN_URL…"
if ! git_ fetch --quiet --tags --force origin; then
  fail "Impossible de récupérer les versions depuis $ORIGIN_URL : l'utilisateur $SERVICE_USER doit pouvoir y accéder (dépôt public en HTTPS, ou clé de déploiement)."
fi

EXPLICIT_TARGET="${1:-}"
if [ -n "$EXPLICIT_TARGET" ]; then
  TARGET="$EXPLICIT_TARGET"
  if ! [[ "$TARGET" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    fail "Version demandée invalide : « $TARGET » (attendu : vX.Y.Z)."
  fi
else
  TARGET="$(git_ tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)"
  [ -n "$TARGET" ] || fail "Aucune version publiée (tag vX.Y.Z) sur $ORIGIN_URL."
fi

TARGET_COMMIT="$(git_ rev-parse -q --verify "refs/tags/$TARGET^{commit}")" || fail "La version $TARGET n'existe pas sur $ORIGIN_URL."
PREV_COMMIT="$(git_ rev-parse HEAD)"
PREV_BRANCH="$(git_ symbolic-ref -q --short HEAD || true)"
PREV_DESC="${PREV_BRANCH:-$(git_ describe --tags --always "$PREV_COMMIT")}"

if [ "$TARGET_COMMIT" = "$PREV_COMMIT" ]; then
  log "Déjà en $TARGET."
  write_status up_to_date "Déjà à jour ($TARGET)."
  exit 0
fi
# Sans version explicite, on ne redescend jamais (ex. installation suivie sur main, en avance sur le dernier tag).
if [ -z "$EXPLICIT_TARGET" ] && [ "$(printf '%s\n' "v$FROM_VERSION" "$TARGET" | sort -V | tail -1)" = "v$FROM_VERSION" ]; then
  log "Version installée v$FROM_VERSION ≥ dernière version publiée $TARGET : rien à faire."
  write_status up_to_date "Version installée v$FROM_VERSION, dernière version publiée $TARGET."
  exit 0
fi

# --- 3. Code + build (l'ancienne version tourne toujours) --------------------
write_status running "Téléchargement et compilation de $TARGET…"
log "Passage de $PREV_DESC à $TARGET…"

restore_code() {
  log "Remise en place du code précédent ($PREV_DESC)…"
  if [ -n "$PREV_BRANCH" ]; then
    git_ checkout --quiet "$PREV_BRANCH" && git_ reset --quiet --hard "$PREV_COMMIT"
  else
    git_ checkout --quiet --detach "$PREV_COMMIT"
  fi && build
}

git_ checkout --quiet --detach "$TARGET" || fail "Échec du checkout de $TARGET."

if ! build; then
  log "La compilation de $TARGET a échoué."
  if restore_code; then
    fail "La compilation de $TARGET a échoué : version précédente remise en place, le panel n'a pas été interrompu."
  fi
  log "ÉCHEC CRITIQUE : impossible de recompiler la version précédente."
  write_status rollback_failed "La compilation de $TARGET a échoué ET la recompilation de la version précédente aussi : intervention manuelle nécessaire (voir ce journal)."
  exit 2
fi

# --- 4. Arrêt, sauvegarde de la base, units ----------------------------------
DB_PATH="$(env_value DATABASE_PATH ./data/containerpanel.sqlite)"
case "$DB_PATH" in
  /*) ;;
  *) DB_PATH="$INSTALL_DIR/apps/api/$DB_PATH" ;; # relatif au WorkingDirectory du service
esac
API_PORT="$(env_value API_PORT 3000)"

write_status running "Redémarrage sur $TARGET…"
log "Arrêt de l'API…"
systemctl stop "$API_UNIT"

BACKUP="$BACKUP_DIR/containerpanel-v$FROM_VERSION-$(date +%Y%m%d-%H%M%S).sqlite"
if [ -f "$DB_PATH" ]; then
  log "Sauvegarde de la base → $BACKUP"
  # Service arrêté : base + WAL copiés ensemble forment un état cohérent.
  for suffix in "" -wal -shm; do
    [ -f "$DB_PATH$suffix" ] && cp -p "$DB_PATH$suffix" "$BACKUP$suffix"
  done
  chown "$SERVICE_USER:" "$BACKUP"*
  # Ne garde que les dernières sauvegardes.
  ls -1t "$BACKUP_DIR"/containerpanel-v*.sqlite 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | while read -r old; do
    rm -f "$old" "$old-wal" "$old-shm"
  done
fi

restore_db() {
  [ -f "$BACKUP" ] || return 0
  log "Restauration de la base depuis $BACKUP"
  rm -f "$DB_PATH" "$DB_PATH-wal" "$DB_PATH-shm"
  for suffix in "" -wal -shm; do
    [ -f "$BACKUP$suffix" ] && cp -p "$BACKUP$suffix" "$DB_PATH$suffix"
  done
  chown "$SERVICE_USER:" "$DB_PATH"*
}

# Units systemd regénérées depuis tous les templates de la nouvelle version
# (scripts/containerpanel-*.template, comme scripts/install-units.sh). Les
# anciennes sont gardées pour le retour arrière ; les nouvelles sont notées
# pour être retirées en cas de retour arrière.
UNITS_CHANGED=0
NEW_UNITS=()
install_unit() { # chemin du template
  local name
  name="$(basename "$1" .template)"
  name="$UNIT_PREFIX-${name#containerpanel-}"
  local target="/etc/systemd/system/$name"
  sed -e "s#__INSTALL_DIR__#${INSTALL_DIR}#g" -e "s#__UNIT_PREFIX__#${UNIT_PREFIX}#g" "$1" >"$TMP_UNITS/$name.new"
  if ! cmp -s "$TMP_UNITS/$name.new" "$target"; then
    if [ -f "$target" ]; then
      cp -p "$target" "$TMP_UNITS/$name.old"
    else
      NEW_UNITS+=("$name")
    fi
    install -m 644 "$TMP_UNITS/$name.new" "$target"
    log "Unit $name mise à jour."
    UNITS_CHANGED=1
  fi
}
restore_units() {
  local old name
  for name in "${NEW_UNITS[@]}"; do
    systemctl disable --now "$name" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/$name"
  done
  for old in "$TMP_UNITS"/*.old; do
    [ -f "$old" ] || continue
    install -m 644 "$old" "/etc/systemd/system/$(basename "$old" .old)"
  done
  systemctl daemon-reload
}

for template in "$INSTALL_DIR"/scripts/containerpanel-*.template; do
  install_unit "$template"
done
[ "$UNITS_CHANGED" = 1 ] && systemctl daemon-reload
# Nouveaux déclencheurs (.path) apportés par cette version : à activer, sinon
# la fonction correspondante du panel reste indisponible.
for name in "${NEW_UNITS[@]}"; do
  case "$name" in *.path) systemctl enable --now "$name" >/dev/null 2>&1 && log "Déclencheur $name activé." ;; esac
done

# --- 5. Redémarrage + contrôle de santé --------------------------------------
healthy() {
  local i
  for ((i = 0; i < HEALTH_TIMEOUT_S; i++)); do
    if curl -fsS -m 2 "http://127.0.0.1:$API_PORT/health" >/dev/null 2>&1; then
      # Encore actif quelques secondes plus tard (pas de crash juste après le démarrage) ?
      sleep 5
      systemctl is-active --quiet "$API_UNIT" || return 1
      [ "$(systemctl show -p NRestarts --value "$API_UNIT")" = "0" ] || return 1
      return 0
    fi
    systemctl is-failed --quiet "$API_UNIT" && return 1
    # Restart=on-failure : un service qui plante au démarrage boucle sans jamais
    # passer « failed ». NRestarts est remis à 0 par chaque `systemctl start`.
    [ "$(systemctl show -p NRestarts --value "$API_UNIT")" -gt 0 ] 2>/dev/null && return 1
    sleep 1
  done
  return 1
}

log "Démarrage de $TARGET…"
systemctl start "$API_UNIT"
if healthy; then
  log "OK : ContainerPanel $TARGET est en ligne."
  write_status success "ContainerPanel mis à jour en $TARGET."
  exit 0
fi

# --- 6. Retour arrière --------------------------------------------------------
log "$TARGET ne démarre pas correctement. Dernières lignes du journal du service :"
journalctl -u "$API_UNIT" -n 30 --no-pager || true
systemctl stop "$API_UNIT"
if restore_code; then
  restore_db
  restore_units
  systemctl start "$API_UNIT"
  if healthy; then
    log "Version précédente (v$FROM_VERSION) remise en place et en ligne."
    write_status rolled_back "$TARGET ne démarrait pas : retour automatique à v$FROM_VERSION (code, base et units restaurés). Détails dans le journal ci-dessous."
    exit 1
  fi
fi
log "ÉCHEC CRITIQUE : le retour arrière n'a pas abouti."
write_status rollback_failed "$TARGET ne démarrait pas et le retour à v$FROM_VERSION a échoué : intervention manuelle nécessaire (sauvegarde de la base : $BACKUP)."
exit 2
