#!/usr/bin/env bash
#
# ContainerPanel installer — Ubuntu 22.04+/24.04, Debian 11+/12+
#
# The panel itself (API + Caddy) runs NATIVELY on the host (systemd + apt
# packages) — it is not containerized. Docker Engine is still installed
# because ContainerPanel uses it to run the *managed projects* (PHP/Node/
# Python/Static), just not itself.
#
# Installs: Docker Engine + Compose plugin (for projects), Node.js 20,
# pnpm, Caddy (native, official apt repo), a dedicated system user
# "containerpanel", a systemd unit for the API, and a Caddyfile serving
# the panel's own domain.
#
# Usage:
#     git clone https://github.com/FlorentChamault/ContainerPanel.git
#     cd ContainerPanel
#     sudo CONTAINERPANEL_DOMAIN=containerpanel.example.com ./scripts/install.sh
#   (the script detects it's running from within a checkout and copies it
#   into place — it does not re-clone over the network in that case)
#
set -euo pipefail

# Only used as a fallback when the script is NOT run from within a local
# checkout (e.g. fetched standalone). HTTPS on purpose: the "containerpanel"
# system user needs no key to fetch release tags (see docs/updates.md).
REPO_URL="${CONTAINERPANEL_REPO_URL:-https://github.com/FlorentChamault/ContainerPanel.git}"
BRANCH="${CONTAINERPANEL_BRANCH:-main}"
SERVICE_USER="containerpanel"
INSTALL_DIR="/home/${SERVICE_USER}/containerpanel"
DOMAIN="${CONTAINERPANEL_DOMAIN:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null || true)"

log()  { printf '\033[1;32m[containerpanel]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[containerpanel]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[containerpanel]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "This script must be run as root (use sudo)."
[ -n "$DOMAIN" ] || fail "Set CONTAINERPANEL_DOMAIN, e.g.: sudo CONTAINERPANEL_DOMAIN=containerpanel.example.com ./scripts/install.sh"

if [ -f /etc/os-release ]; then
  . /etc/os-release
else
  fail "Cannot detect OS (missing /etc/os-release). Ubuntu/Debian only."
fi

case "$ID" in
  ubuntu|debian) ;;
  *) fail "Unsupported OS: $ID. This script supports Ubuntu and Debian only." ;;
esac

log "Detected $PRETTY_NAME — panel domain: $DOMAIN"

# --- 1. Prerequisites -------------------------------------------------------
log "Installing prerequisites..."
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg git ufw rsync \
  debian-keyring debian-archive-keyring apt-transport-https >/dev/null

# --- 2. Docker Engine + Compose plugin (used to run managed PROJECTS) ------
if ! command -v docker >/dev/null 2>&1; then
  log "Installing Docker Engine + Compose plugin..."
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/${ID}/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc

  ARCH="$(dpkg --print-architecture)"
  CODENAME="$(. /etc/os-release && echo "$VERSION_CODENAME")"
  echo "deb [arch=${ARCH} signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${ID} ${CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list

  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  systemctl enable --now docker
else
  log "Docker already installed ($(docker --version)), skipping."
fi
docker compose version >/dev/null 2>&1 || fail "Docker Compose plugin not available after install."

# --- 3. Node.js 20 + pnpm (for the panel itself, native) -------------------
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/^v//' | cut -d. -f1)" -lt 20 ]; then
  log "Installing Node.js 20..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
else
  log "Node.js already installed ($(node -v)), skipping."
fi
corepack enable
corepack prepare pnpm@9 --activate

# --- 4. Caddy (native, official apt repo) -----------------------------------
if ! command -v caddy >/dev/null 2>&1; then
  log "Installing Caddy..."
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
    | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
    | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -qq
  apt-get install -y -qq caddy >/dev/null
else
  log "Caddy already installed ($(caddy version)), skipping."
fi

# --- 5. Dedicated system user -----------------------------------------------
if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  log "Creating system user '$SERVICE_USER' (home: /home/${SERVICE_USER})..."
  useradd --system --create-home --home-dir "/home/${SERVICE_USER}" --shell /usr/sbin/nologin "$SERVICE_USER"
fi
usermod -aG docker "$SERVICE_USER"

# Autorise uniquement le redémarrage du service Caddy sans mot de passe —
# utilisé par l'action "Redémarrer" de l'Admin Area (Services). Liste
# blanche stricte côté API (voir apps/api/src/system/routes.ts) : seule la
# commande exacte ci-dessous peut être invoquée, jamais un nom arbitraire.
cat > /etc/sudoers.d/containerpanel-caddy <<EOF
$SERVICE_USER ALL=(root) NOPASSWD: /usr/bin/systemctl restart caddy
EOF
chmod 440 /etc/sudoers.d/containerpanel-caddy
visudo -cf /etc/sudoers.d/containerpanel-caddy >/dev/null

# --- 6. Fetch ContainerPanel -------------------------------------------------
if [ -d "$INSTALL_DIR/.git" ]; then
  log "Updating existing installation in $INSTALL_DIR..."
  sudo -u "$SERVICE_USER" git -C "$INSTALL_DIR" fetch --quiet origin "$BRANCH"
  sudo -u "$SERVICE_USER" git -C "$INSTALL_DIR" checkout --quiet "$BRANCH"
  sudo -u "$SERVICE_USER" git -C "$INSTALL_DIR" pull --quiet origin "$BRANCH"
elif [ -n "$SOURCE_DIR" ] && [ "$SOURCE_DIR" != "$INSTALL_DIR" ]; then
  log "Copying local checkout ($SOURCE_DIR) into $INSTALL_DIR..."
  mkdir -p "$INSTALL_DIR"
  rsync -a --exclude 'node_modules' --exclude 'dist' --exclude 'data/projects' \
    "$SOURCE_DIR"/ "$INSTALL_DIR"/
else
  log "Cloning ContainerPanel into $INSTALL_DIR (repo is private: the '$SERVICE_USER' user needs its own repo access, e.g. a deploy key)..."
  sudo -u "$SERVICE_USER" git clone --quiet --branch "$BRANCH" "$REPO_URL" "$INSTALL_DIR"
fi
cd "$INSTALL_DIR"

# --- 7. Environment configuration -------------------------------------------
if [ ! -f .env ]; then
  log "Generating .env from .env.example..."
  cp .env.example .env
  SECRET="$(openssl rand -hex 32)"
  sed -i "s#^SESSION_SECRET=.*#SESSION_SECRET=${SECRET}#" .env
  sed -i "s#^PANEL_DOMAIN=.*#PANEL_DOMAIN=${DOMAIN}#" .env
  sed -i "s#^DATABASE_PATH=.*#DATABASE_PATH=${INSTALL_DIR}/data/containerpanel.sqlite#" .env
  sed -i "s#^PROJECTS_ROOT=.*#PROJECTS_ROOT=${INSTALL_DIR}/data/projects#" .env
  sed -i "s#^COOKIE_SECURE=.*#COOKIE_SECURE=true#" .env
  warn "Edit ${INSTALL_DIR}/.env to set ADMIN_EMAIL / ADMIN_PASSWORD before first login."
else
  log ".env already present, leaving it untouched."
fi
mkdir -p data/projects
chown -R "${SERVICE_USER}:${SERVICE_USER}" "$INSTALL_DIR"
chmod 600 .env

# --- 8. Build the panel (as the service user) -------------------------------
log "Installing dependencies and building the panel..."
sudo -u "$SERVICE_USER" pnpm install --frozen-lockfile
sudo -u "$SERVICE_USER" pnpm build

# --- 9. systemd unit for the API --------------------------------------------
log "Installing systemd service..."
sed "s#__INSTALL_DIR__#${INSTALL_DIR}#g" scripts/containerpanel-api.service.template \
  > /etc/systemd/system/containerpanel-api.service
# Mises à jour depuis le panel : l'API (NoNewPrivileges, pas de sudo) écrit
# data/update/request, la path unit démarre scripts/update.sh en root.
for unit in containerpanel-update.service containerpanel-update.path; do
  sed -e "s#__INSTALL_DIR__#${INSTALL_DIR}#g" -e "s#__UNIT_PREFIX__#containerpanel#g" "scripts/${unit}.template" > "/etc/systemd/system/${unit}"
done
mkdir -p data/update
chown "${SERVICE_USER}:${SERVICE_USER}" data/update
systemctl daemon-reload
systemctl enable --now containerpanel-api
systemctl enable --now containerpanel-update.path

# --- 10. Caddyfile for the panel domain -------------------------------------
log "Configuring Caddy for ${DOMAIN}..."
API_PORT_VALUE="$(grep -E '^API_PORT=' .env | cut -d= -f2)"
sed -e "s#__PANEL_DOMAIN__#${DOMAIN}#g" -e "s#__INSTALL_DIR__#${INSTALL_DIR}#g" -e "s#__API_PORT__#${API_PORT_VALUE}#g" \
  proxy/Caddyfile.template > /etc/caddy/Caddyfile
# Le panel doit pouvoir éditer le Caddyfile depuis Réglages (lecture/écriture
# en direct via l'Admin API + persistance sur disque) — appartient à
# l'utilisateur système du panel, lisible par tous (dont l'utilisateur caddy).
chown "${SERVICE_USER}:${SERVICE_USER}" /etc/caddy/Caddyfile
chmod 644 /etc/caddy/Caddyfile
systemctl enable --now caddy
systemctl reload caddy

# --- 11. Firewall (best-effort, only if ufw is active) -----------------------
if command -v ufw >/dev/null 2>&1; then
  if ufw status | grep -q "Status: active"; then
    log "Opening ports 22, 80, 443 via ufw..."
    ufw allow 22/tcp >/dev/null || true
    ufw allow 80/tcp >/dev/null || true
    ufw allow 443/tcp >/dev/null || true
  else
    warn "ufw is installed but inactive — skipping firewall rules. Enable it manually if needed."
  fi
fi

log "Done."
log "  - Panel:  https://${DOMAIN}/ (TLS auto-provisioned by Caddy via Let's Encrypt)"
log "  - Service: systemctl status containerpanel-api"
log "  - Config:  ${INSTALL_DIR}/.env"
log "Edit ${INSTALL_DIR}/.env (ADMIN_EMAIL/ADMIN_PASSWORD) then: systemctl restart containerpanel-api"
