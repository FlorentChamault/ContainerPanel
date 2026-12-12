// Limite les essais de mot de passe et de code. En mémoire : un redémarrage du
// panel remet les compteurs à zéro, ce qu'un attaquant ne peut pas provoquer.
export class Throttle {
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(
    private readonly maxFailures: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  // Secondes à attendre, 0 = essai autorisé.
  retryAfter(key: string): number {
    const entry = this.failures.get(key);
    if (!entry || entry.count < this.maxFailures) return 0;
    return Math.max(0, Math.ceil((entry.until - this.now()) / 1000));
  }

  // Renvoie true quand cet échec déclenche le blocage.
  fail(key: string): boolean {
    const now = this.now();
    for (const [k, entry] of this.failures) if (entry.until <= now) this.failures.delete(k);
    const count = (this.failures.get(key)?.count ?? 0) + 1;
    this.failures.set(key, { count, until: now + this.windowMs });
    return count === this.maxFailures;
  }

  reset(key: string): void {
    this.failures.delete(key);
  }
}

// Un abonné IPv6 dispose d'au moins un /64 : compter par adresse lui donnerait
// des milliards d'essais.
export function clientKey(ip: string): string {
  if (!ip.includes(":") || ip.startsWith("::ffff:")) return ip.replace(/^::ffff:/, "");
  const [head, tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(":")}::/64`;
}
