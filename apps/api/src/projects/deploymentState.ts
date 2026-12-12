import type { Deployment } from "@containerpanel/shared";

// Remplacements sans coupure en cours ou terminés, en mémoire. Module à part :
// les sauvegardes, les alertes et les mises à jour ont besoin de savoir si un
// remplacement est en cours sans dépendre de toute la mécanique.
const deployments = new Map<string, Deployment>();
const key = (projectId: string, service: string) => `${projectId}/${service}`;

export function getDeployment(projectId: string, service: string): Deployment | null {
  return deployments.get(key(projectId, service)) ?? null;
}

export function setDeployment(projectId: string, service: string, step: string): void {
  deployments.set(key(projectId, service), { state: "running", step, message: null, finishedAt: null });
}

export function finishDeployment(projectId: string, service: string, state: "success" | "failed", message: string | null): void {
  deployments.set(key(projectId, service), { state, step: "", message, finishedAt: new Date().toISOString() });
}

export function clearDeployment(projectId: string, service: string): void {
  deployments.delete(key(projectId, service));
}

// Déploiement depuis Git en cours : il occupe tout le projet (gitDeploy.ts).
let gitDeployment: string | null = null;

export function setGitDeployment(projectId: string | null): void {
  gitDeployment = projectId;
}

// Dans tout le panel, dans un projet, ou pour un service précis.
export function isDeploying(projectId?: string, service?: string): boolean {
  return (gitDeployment !== null && (projectId ?? gitDeployment) === gitDeployment) || isReplacing(projectId, service);
}

// Opérations lancées à la main et qui répondent à la fin (démarrage, rebuild…).
// Elles ne se gênent pas entre elles, mais un déploiement attend qu'elles finissent.
const manualOperations = new Map<string, number>();

export async function trackOperation<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
  manualOperations.set(projectId, (manualOperations.get(projectId) ?? 0) + 1);
  try {
    return await operation();
  } finally {
    manualOperations.set(projectId, manualOperations.get(projectId)! - 1);
  }
}

export const hasManualOperation = (projectId?: string) =>
  projectId === undefined ? [...manualOperations.values()].some((n) => n > 0) : (manualOperations.get(projectId) ?? 0) > 0;

// Remplacement sans coupure en cours.
export function isReplacing(projectId?: string, service?: string): boolean {
  return [...deployments].some(([k, d]) => {
    if (d.state !== "running") return false;
    if (projectId === undefined) return true;
    return service === undefined ? k.startsWith(`${projectId}/`) : k === key(projectId, service);
  });
}
