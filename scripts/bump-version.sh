#!/usr/bin/env bash
# Aligne le numéro de version des quatre package.json du monorepo.
# Usage : scripts/bump-version.sh 0.3.0
set -euo pipefail

VERSION="${1:-}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Usage : $0 X.Y.Z" >&2; exit 2; }

cd "$(git rev-parse --show-toplevel)"
for f in package.json apps/api/package.json apps/web/package.json packages/shared/package.json; do
  grep -q '^  "version": ' "$f" || { echo "ERREUR : pas de champ version dans $f" >&2; exit 1; }
  sed -i "0,/^  \"version\": *\"[^\"]*\"/s//  \"version\": \"$VERSION\"/" "$f"
  echo "$f -> $VERSION"
done
echo "Pensez à committer : git commit -am \"Version $VERSION\""
