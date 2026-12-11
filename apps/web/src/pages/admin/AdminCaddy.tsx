import CaddyfileEditor from "../../components/CaddyfileEditor";
import { PageHeader } from "../../components/ui";

export default function AdminCaddy() {
  return (
    <div>
      <PageHeader title="Caddy" />
      <CaddyfileEditor />
    </div>
  );
}
