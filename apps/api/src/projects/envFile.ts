import { MASKED_VALUE } from "@containerpanel/shared";

// Masquage des secrets du .env : l'API n'envoie que le fichier masqué, et remet
// les vraies valeurs à l'enregistrement. Dans le doute, une valeur est masquée.

// Un .env découpé en morceaux ; `key` absent = texte sans valeur, montré tel quel.
interface Segment {
  text: string;
  key?: string;
  // Parties de `text` autour de la valeur ; `value` garde ses guillemets.
  before?: string;
  value?: string;
  after?: string;
}

// `# CLE=valeur` compte aussi : une clé API commentée reste une clé API.
// Avec « = » seulement : « # Note : … » est une phrase.
const ASSIGNMENT = /^(\s*(?:(?:export\s+)?(?=[\w.-]+\s*[=:])|#+\s*(?:export\s+)?(?=[\w.-]+\s*=))([A-Za-z_][\w.-]*)\s*[=:]\s*)([\s\S]*)$/;
const END_OF_VALUE = /^\s*(?:#[\s\S]*)?$/;
const BARE_NAME = /^\s*(?:export\s+)?[A-Za-z_]\w{0,39}\s*$/;
const OPAQUE = "";

function parse(content: string): Segment[] {
  const lines = content.split("\n");
  const segments: Segment[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = ASSIGNMENT.exec(line);
    if (!match) {
      // Ni commentaire ni nom seul : morceau de clé collé sans guillemets, par
      // exemple. Masqué en entier.
      const plain = line.trim() === "" || /^\s*#/.test(line) || BARE_NAME.test(line);
      segments.push(plain ? { text: line } : { text: line, key: OPAQUE, before: "", value: line, after: "" });
      continue;
    }
    const [, before, key, rest] = match;
    const commented = /^\s*#/.test(before);
    const quote = rest[0] === '"' || rest[0] === "'" ? rest[0] : null;
    if (quote) {
      // Valeur entre guillemets, éventuellement sur plusieurs lignes. Sans
      // guillemet fermant, tout le reste du fichier en fait partie.
      const closing = quote === '"' ? /^"(?:[^"\\]|\\[\s\S])*"/ : /^'[^']*'/;
      const text = commented ? rest : [rest, ...lines.slice(i + 1)].join("\n");
      let value = closing.exec(text)?.[0] ?? text;
      let after = text.slice(value.length).split("\n", 1)[0];
      // Du texte collé après le guillemet fermant : on ne sait pas ce que c'est.
      if (!END_OF_VALUE.test(after)) [value, after] = [value + after, ""];
      i += value.split("\n").length - 1;
      segments.push({ text: before + value + after, key, before, value, after });
      continue;
    }
    const value = /^(?:(?!\s#)[\s\S])*/.exec(rest)![0].trimEnd();
    segments.push({ text: line, key, before, value, after: rest.slice(value.length) });
  }
  return segments;
}

const SECRET_NAME = /PASS|PWD|SECRET|TOKEN|KEY|CREDENTIAL|PRIVATE|AUTH|SALT|CERT|DSN|WEBHOOK|SIGN|HASH|PIN$|OTP|COOKIE|SESSION/i;
const HARMLESS_NAME =
  /^(?:NODE_ENV|APP_ENV|APP_NAME|ENV|ENVIRONMENT|TZ|LANG|LC_\w+|PUID|PGID|UID|GID|COMPOSE_PROJECT_NAME|COMPOSE_PROFILES|COMPOSE_FILE)$|(?:^|_)(?:HOST|HOSTNAME|PORT|DOMAIN|VERSION|TIMEZONE|LOCALE|REGION|MODE|LEVEL|DRIVER|DIALECT)$/i;
const HARMLESS_VALUE = /^(?:true|false|yes|no|on|off|\d{1,6}|\$\{\w+\})$/i;
// Adresse nue : sans identifiants, chemin ni paramètres, où se cachent les jetons.
const BARE_URL = /^https?:\/\/[\w.-]+(?::\d+)?\/?$/;

function isVisible(key: string, quoted: string): boolean {
  const value = quoted.replace(/^(["'])([\s\S]*)\1$/, "$2");
  if (value === "") return true;
  if (key === OPAQUE || SECRET_NAME.test(key)) return false;
  return HARMLESS_VALUE.test(value) || BARE_URL.test(value) || (HARMLESS_NAME.test(key) && /^[\w .,+/-]{1,64}$/.test(value));
}

export function maskEnv(content: string): string {
  return parse(content)
    .map((s) => (s.key === undefined || isVisible(s.key, s.value!) ? s.text : s.before + MASKED_VALUE + s.after))
    .join("\n");
}

// Remet les valeurs du fichier à la place de celles restées masquées. Échoue
// plutôt que de deviner : une erreur ici écraserait un secret.
export function unmaskEnv(edited: string, original: string): string {
  if (!edited.includes(MASKED_VALUE)) return edited;
  const known = new Map<string, string[]>();
  for (const s of parse(original)) if (s.key !== undefined) known.set(s.key, [...(known.get(s.key) ?? []), s.value!]);

  const segments = parse(edited);
  const counts = new Map<string, number>();
  for (const s of segments) if (s.key !== undefined) counts.set(s.key, (counts.get(s.key) ?? 0) + 1);

  const seen = new Map<string, number>();
  return segments
    .map((s) => {
      if (s.key === undefined) return s.text;
      const index = seen.get(s.key) ?? 0;
      seen.set(s.key, index + 1);
      if (!s.value!.includes(MASKED_VALUE)) return s.text;

      const name = s.key === OPAQUE ? "une ligne sans nom de variable" : `« ${s.key} »`;
      const reveal = "Affichez les valeurs, puis refaites la modification.";
      if (s.value !== MASKED_VALUE) throw new Error(`La valeur de ${name} mélange du texte et des points de masquage. ${reveal}`);
      const values = known.get(s.key) ?? [];
      if (values.length === 0) throw new Error(`${name} est masquée mais n'existe pas dans le fichier actuel (variable renommée ?). ${reveal}`);
      // Même nom plusieurs fois : on s'appuie sur l'ordre, sauf s'il en manque une.
      if (new Set(values).size > 1 && values.length !== counts.get(s.key)) {
        throw new Error(`${name} apparaît plusieurs fois : impossible de savoir quelle valeur garder. ${reveal}`);
      }
      return s.before + (values[index] ?? values[0]) + s.after;
    })
    .join("\n");
}
