import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { projects } from "../db/schema.js";

const DIACRITICS = /[̀-ͯ]/g;

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFD")
    .replace(DIACRITICS, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || "project";
}

export function uniqueSlug(name: string): string {
  const base = slugify(name);
  let slug = base;
  let suffix = 2;
  while (db.select({ id: projects.id }).from(projects).where(eq(projects.slug, slug)).get()) {
    slug = `${base}-${suffix++}`;
  }
  return slug;
}
