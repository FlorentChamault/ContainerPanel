import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, newSecret, otpauthUri, totpCode, verifyTotp } from "../src/auth/totp.js";

// Clé et valeurs de l'annexe B de la RFC 6238 (SHA-1), réduites à 6 chiffres.
const SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("vecteur RFC 6238 à t=%i", (seconds, code) => {
    expect(totpCode(SECRET, seconds * 1000)).toBe(code);
  });

  it("base32 : vecteurs RFC 4648 et aller-retour", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Encode(Buffer.from("fooba"))).toBe("MZXW6YTB");
    for (let i = 0; i < 50; i++) {
      const secret = newSecret();
      expect(secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(base32Encode(base32Decode(secret))).toBe(secret);
    }
  });

  it("accepte la période voisine, pas au-delà", () => {
    const now = 1_700_000_000_000;
    for (const shift of [-30_000, 0, 30_000]) expect(verifyTotp(SECRET, totpCode(SECRET, now + shift), -1, now)).not.toBeNull();
    for (const shift of [-90_000, 90_000]) expect(verifyTotp(SECRET, totpCode(SECRET, now + shift), -1, now)).toBeNull();
  });

  it("refuse un code déjà utilisé", () => {
    const now = 1_700_000_000_000;
    const step = verifyTotp(SECRET, totpCode(SECRET, now), -1, now)!;
    expect(verifyTotp(SECRET, totpCode(SECRET, now), step, now)).toBeNull();
    expect(verifyTotp(SECRET, totpCode(SECRET, now + 30_000), step, now + 30_000)).toBe(step + 1);
  });

  it("refuse un format inattendu", () => {
    for (const code of ["", "12345", "1234567", "abcdef", "１２３４５６"]) expect(verifyTotp(SECRET, code)).toBeNull();
  });

  it("produit une adresse lisible par les applications", () => {
    const uri = new URL(otpauthUri(SECRET, "admin@example.com", "ContainerPanel"));
    expect(uri.protocol).toBe("otpauth:");
    expect(decodeURIComponent(uri.pathname)).toContain("ContainerPanel:admin@example.com");
    expect(uri.searchParams.get("secret")).toBe(SECRET);
  });
});
