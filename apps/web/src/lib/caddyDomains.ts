// Extraction heuristique des adresses de site (domaines) à partir d'un texte
// Caddyfile — ne capture que les en-têtes de bloc de premier niveau (avant
// une accolade ouvrante alors que la profondeur est à 0), pour ignorer les
// directives internes qui ouvrent elles aussi des blocs (header {, @static {...).
export function extractCaddyDomains(text: string | null | undefined): string[] {
  if (!text) return [];

  const domains: string[] = [];
  let depth = 0;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const braceIndex = line.indexOf("{");
    if (depth === 0 && braceIndex !== -1) {
      const header = line.slice(0, braceIndex).trim();
      for (const token of header.split(/[\s,]+/)) {
        if (token && !token.startsWith("@")) domains.push(token);
      }
    }

    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
  }

  return [...new Set(domains)];
}
