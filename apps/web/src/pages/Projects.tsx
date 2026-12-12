import { useNavigate } from "react-router-dom";
import { ChevronRight, Plus } from "lucide-react";
import { ButtonLink, EmptyState, Loading, PageHeader, Panel, StatusDot, Table, Tag, Td, Th, Tr, runningTone } from "../components/ui";
import { orderedProjects, useProjects } from "../hooks/useProjects";
import { extractCaddyDomains } from "../lib/caddyDomains";

export default function Projects() {
  const navigate = useNavigate();
  const { projects, loading, summary } = useProjects();
  const rows = orderedProjects(projects);
  const counts = new Map(summary?.projects.map((c) => [c.projectId, c]));

  return (
    <div>
      <PageHeader
        title="Projets"
        actions={
          <ButtonLink to="/projects/new" variant="primary">
            <Plus size={14} strokeWidth={2.5} />
            Nouveau projet
          </ButtonLink>
        }
      />

      {loading ? (
        <Loading />
      ) : (
        <Panel>
          {rows.length === 0 ? (
            <EmptyState>Aucun projet pour le moment.</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Nom</Th>
                  <Th>Services</Th>
                  <Th>Dépôt</Th>
                  <Th>DNS</Th>
                  <Th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {rows.map(({ project: p, depth }) => {
                  const childCount = projects.filter((c) => c.parentId === p.id).length;
                  const domains = [...new Set(extractCaddyDomains(p.caddyConfig))];
                  const open = () => navigate(`/projects/${p.id}`);
                  const count = counts.get(p.id);
                  return (
                    <Tr key={p.id} interactive onClick={open}>
                      <Td>
                        {depth === 1 && <span className="mr-1.5 font-mono text-slate-500">└</span>}
                        <a
                          href={`/projects/${p.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            open();
                          }}
                          className={depth === 0 ? "font-semibold" : "font-medium"}
                        >
                          {p.name}
                        </a>
                        {p.isGroup && <Tag className="ml-2">regroupement</Tag>}
                        {childCount > 0 && (
                          <span className="ml-2 font-mono text-[11px] text-slate-500">
                            {childCount} sous-projet{childCount > 1 ? "s" : ""}
                          </span>
                        )}
                      </Td>
                      <Td className="whitespace-nowrap">
                        {!count ? (
                          <span className="font-mono text-[11.5px] text-slate-500">—</span>
                        ) : count.total === 0 ? (
                          <span className="font-mono text-[11.5px] text-slate-500">aucun</span>
                        ) : (
                          <StatusDot tone={runningTone(count.running, count.total, count.unhealthy)}>
                            {count.running} / {count.total}
                            {count.unhealthy > 0 && ` · ${count.unhealthy} unhealthy`}
                          </StatusDot>
                        )}
                      </Td>
                      <Td className="font-mono text-[11.5px] text-slate-400">{p.repoUrl ?? "—"}</Td>
                      <Td className="font-mono text-[11.5px]">
                        {domains.length > 0 ? (
                          domains.map((d, i) => (
                            <span key={d}>
                              {i > 0 && <span className="text-slate-600"> / </span>}
                              <span className="text-accent">{d}</span>
                            </span>
                          ))
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </Td>
                      <Td className="text-right text-slate-500">
                        <ChevronRight size={14} className="inline" />
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Panel>
      )}
    </div>
  );
}
