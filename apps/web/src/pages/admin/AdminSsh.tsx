import SshKeyBox from "../../components/SshKeyBox";
import { PageHeader, Panel, PanelHeader } from "../../components/ui";

export default function AdminSsh() {
  return (
    <div>
      <PageHeader title="SSH" />
      <Panel>
        <PanelHeader title="Clé SSH du serveur" />
        <div className="p-3.5">
          <SshKeyBox />
        </div>
      </Panel>
    </div>
  );
}
