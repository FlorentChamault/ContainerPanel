#!/usr/bin/env bash
# Installe (ou réinstalle) les units systemd de ContainerPanel à partir des
# templates scripts/containerpanel-*.template, puis active l'API et les
# déclencheurs (.path) : mises à jour et redémarrage de Caddy depuis le panel.
#
# Appelé par install.sh ; à relancer à la main si le panel signale qu'un
# déclencheur n'est pas installé :   sudo scripts/install-units.sh
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "À lancer en root : sudo $0" >&2
  exit 1
fi

INSTALL_DIR="${CP_INSTALL_DIR:-$(dirname "$(dirname "$(readlink -f "$0")")")}"
UNIT_PREFIX="${CP_UNIT_PREFIX:-containerpanel}"
SERVICE_USER="$(stat -c %U "$INSTALL_DIR")"

# Garde-fou : ne jamais pointer les units vers un dossier qui n'est pas une
# installation (copie de développement, chemin vide…).
if [ ! -f "$INSTALL_DIR/.env" ] || [ ! -f "$INSTALL_DIR/scripts/containerpanel-api.service.template" ]; then
  echo "ERREUR : $INSTALL_DIR n'est pas une installation de ContainerPanel (.env absent)." >&2
  exit 1
fi
if [ "$SERVICE_USER" = root ]; then
  echo "ERREUR : $INSTALL_DIR appartient à root ; il doit appartenir à l'utilisateur du service." >&2
  exit 1
fi

units=()
for template in "$INSTALL_DIR"/scripts/containerpanel-*.template; do
  name="$(basename "$template" .template)"
  name="$UNIT_PREFIX-${name#containerpanel-}"
  sed -e "s#__INSTALL_DIR__#${INSTALL_DIR}#g" -e "s#__UNIT_PREFIX__#${UNIT_PREFIX}#g" "$template" \
    >"/etc/systemd/system/$name"
  units+=("$name")
  echo "Unit $name installée."
done

# Dossiers où l'API dépose ses demandes (surveillés par les .path).
for dir in update caddy-restart firewall; do
  install -d -o "$SERVICE_USER" -g "$SERVICE_USER" "$INSTALL_DIR/data/$dir"
done

# Ancienne méthode (sudo depuis l'API) : inopérante avec NoNewPrivileges=true.
rm -f /etc/sudoers.d/containerpanel-caddy

systemctl daemon-reload
systemctl enable --now "$UNIT_PREFIX-api.service"
for name in "${units[@]}"; do
  case "$name" in *.path) systemctl enable --now "$name" ;; esac
done
