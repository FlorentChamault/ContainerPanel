import { describe, expect, it } from "vitest";
import { MASKED_VALUE as M } from "@containerpanel/shared";
import { maskEnv, unmaskEnv } from "../src/projects/envFile.js";

const FILE = `# Base
NODE_ENV=production
PORT=3000
DB_HOST=postgres
DB_PASSWORD=hunter2 # à changer
DATABASE_URL="postgres://u:p4ss@db/app"
PUBLIC_URL=https://exemple.fr
HOOK=https://hooks.exemple.fr/services/T0/secret
export API_KEY='sk-abc'
# OLD_TOKEN=jeton-commente
# Note : une phrase
PIN=1234
EMPTY=
MULTI="-----BEGIN KEY-----
ligne-secrete
-----END KEY-----"
PASSTHROUGH
MODE: yaml-style
CUSTOM=valeur inconnue
`;

const SECRETS = ["hunter2", "p4ss", "/T0/", "sk-abc", "jeton-commente", "1234", "BEGIN KEY", "ligne-secrete", "inconnue"];

describe("maskEnv", () => {
  it("masque les secrets et garde le reste lisible", () => {
    expect(maskEnv(FILE)).toBe(`# Base
NODE_ENV=production
PORT=3000
DB_HOST=postgres
DB_PASSWORD=${M} # à changer
DATABASE_URL=${M}
PUBLIC_URL=https://exemple.fr
HOOK=${M}
export API_KEY=${M}
# OLD_TOKEN=${M}
# Note : une phrase
PIN=${M}
EMPTY=
MULTI=${M}
PASSTHROUGH
MODE: yaml-style
CUSTOM=${M}
`);
  });

  it.each([
    ["guillemet jamais fermé", 'A="secret1\nB=secret2\nC=secret3'],
    ["texte après le guillemet", 'A="x"secret1'],
    ["clé collée sans guillemets", "-----BEGIN\nsecret1secret1secret1secret1secret1secret1secret1\n"],
    ["fins de ligne Windows", "DB_PASSWORD=secret1\r\nB=secret2\r\n"],
    ["identifiants dans une adresse", "SITE_HOST=user:secret1@hote"],
    ["nom trompeur", "PASSWORD_VERSION=secret1"],
  ])("ne laisse rien passer : %s", (_name, content) => {
    const masked = maskEnv(content);
    expect(masked).not.toMatch(/secret/);
    expect(unmaskEnv(masked, content)).toBe(content);
  });
});

describe("unmaskEnv", () => {
  it("rend le fichier à l'identique", () => {
    const masked = maskEnv(FILE);
    for (const secret of SECRETS) expect(masked).not.toContain(secret);
    expect(unmaskEnv(masked, FILE)).toBe(FILE);
  });

  it("applique les modifications autour des valeurs masquées", () => {
    const edited = maskEnv(FILE).replace("PORT=3000", "PORT=4000").replace(`API_KEY=${M}`, "API_KEY=nouvelle").replace("# OLD_TOKEN", "OLD_TOKEN");
    const result = unmaskEnv(edited, FILE);
    expect(result).toContain("PORT=4000");
    expect(result).toContain("export API_KEY=nouvelle");
    expect(result).toContain("\nOLD_TOKEN=jeton-commente");
    expect(result).toContain("DB_PASSWORD=hunter2 # à changer");
  });

  it("refuse plutôt que de perdre un secret", () => {
    expect(() => unmaskEnv(`NOUVEAU_NOM=${M}`, FILE)).toThrow(/NOUVEAU_NOM/);
    expect(() => unmaskEnv(`API_KEY=${M}suite`, FILE)).toThrow(/mélange/);
  });

  it("variable en double : suit l'ordre, refuse si une a disparu", () => {
    const file = "K=un-secret\nK=deux-secret\n";
    expect(unmaskEnv(maskEnv(file), file)).toBe(file);
    expect(() => unmaskEnv(`K=${M}\n`, file)).toThrow(/plusieurs fois/);
  });

  it("une valeur contenant $& n'est pas interprétée", () => {
    expect(unmaskEnv(`K=${M}`, "K=a$&b$1")).toBe("K=a$&b$1");
  });
});
