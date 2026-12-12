import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "shared", root: "packages/shared", include: ["test/**/*.test.ts"] } },
      {
        test: {
          name: "api",
          root: "apps/api",
          include: ["test/**/*.test.ts"],
          // Base en mémoire et dossier temporaire : un fichier de test = un
          // processus = un panel neuf, sans Docker ni Caddy.
          setupFiles: ["test/setup.ts"],
        },
      },
    ],
  },
});
