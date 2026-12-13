import CaddyfileEditor from "../../components/CaddyfileEditor";
import CaddySites from "../../components/CaddySites";
import { PageHeader } from "../../components/ui";

export default function AdminCaddy() {
  return (
    <div className="space-y-5">
      <PageHeader title="Caddy" />
      <CaddySites />
      <CaddyfileEditor />
    </div>
  );
}
