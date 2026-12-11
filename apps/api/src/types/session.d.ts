import "fastify";

declare module "fastify" {
  interface Session {
    email?: string;
  }
}
