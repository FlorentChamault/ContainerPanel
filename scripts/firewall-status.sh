#!/usr/bin/env bash
# Écrit l'état du pare-feu et la liste des ports à l'écoute, que seul root peut
# lire en entier. Lancé par containerpanel-firewall.service quand la page
# Admin Area > Pare-feu est ouverte. Ne modifie aucune règle.
set -euo pipefail
export LC_ALL=C

# /run/<préfixe>-firewall, créé par systemd, inaccessible en écriture au panel.
: "${RUNTIME_DIRECTORY:?à lancer par systemd (containerpanel-firewall.service)}"

tmp="$(mktemp "$RUNTIME_DIRECTORY/status.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
{
  echo "## ufw"
  if command -v ufw >/dev/null; then ufw status verbose; else echo "absent"; fi
  echo "## ports"
  ss -Hltunp
} >"$tmp"
chmod 640 "$tmp"
mv "$tmp" "$RUNTIME_DIRECTORY/status"
