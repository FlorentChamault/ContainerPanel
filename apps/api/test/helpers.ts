import type { FastifyInstance, InjectOptions } from "fastify";
import { buildApp } from "../src/app.js";
import { migrate } from "../src/db/migrate.js";

export const CREDENTIALS = { email: "admin@example.com", password: "mot-de-passe-de-test" };


// Un navigateur : garde ses cookies et a sa propre adresse, transmise par Caddy.
export class Browser {
  private cookie: string | undefined;

  constructor(
    private readonly app: FastifyInstance,
    private readonly ip = "203.0.113.1",
  ) {}

  async request(method: InjectOptions["method"], url: string, payload?: object) {
    const response = await this.app.inject({
      method,
      url,
      payload,
      headers: { "x-forwarded-for": this.ip, ...(this.cookie ? { cookie: this.cookie } : {}) },
    });
    const set = response.cookies.find((c) => c.name === "sessionId");
    if (set) this.cookie = set.value ? `sessionId=${encodeURIComponent(set.value)}` : undefined;
    return response;
  }

  get = (url: string) => this.request("GET", url);
  post = (url: string, payload?: object) => this.request("POST", url, payload);
  put = (url: string, payload?: object) => this.request("PUT", url, payload);
  delete = (url: string) => this.request("DELETE", url);
  login = (password = CREDENTIALS.password) => this.post("/api/auth/login", { ...CREDENTIALS, password });

  // Copie du cookie, comme l'aurait un voleur.
  clone(ip: string): Browser {
    const copy = new Browser(this.app, ip);
    copy.cookie = this.cookie;
    return copy;
  }
}

export async function createTestApp() {
  migrate({ info: () => {} });
  const app = await buildApp();
  await app.ready();
  return app;
}
