import "fastify";

declare module "fastify" {
  interface Session {
    email?: string;
    // Mot de passe accepté, code de double authentification attendu.
    pendingLogin?: { email: string; at: number };
    // Secret TOTP proposé, pas encore confirmé par un premier code.
    twoFactorSetup?: string;
  }
}
