import { Link } from "@tanstack/react-router";

import { ExternalAccessPanel } from "../components/ExternalAccessPanel";
import { InstanceSkillsPanel } from "../components/InstanceSkillsPanel";
import { InstanceLogsPanel } from "../components/InstanceLogsPanel";
import { PageHeader } from "../components/PageHeader";
import { useAppData } from "../context/AppDataContext";
import { getAccessUrl } from "../utils/externalAccess";

type Props = {
  instanceId: string;
};

function isReadOnlyUser(currentUser: ReturnType<typeof useAppData>["currentUser"]) {
  if (!currentUser || currentUser.user.isOwner) {
    return false;
  }

  const hasAdminRole = currentUser.roles.some((role) => role.id === "builtin-admin");
  const hasViewerRole = currentUser.roles.some((role) => role.id === "builtin-viewer");
  return hasViewerRole && !hasAdminRole;
}

export function ContainerDetailPage({ instanceId }: Props) {
  const {
    instances,
    skills,
    syncingInstanceSkillId,
    startInstance,
    stopInstance,
    restartInstance,
    deleteInstance,
    updateInstanceExternalAccess,
    createInstanceCustomExternalAccess,
    updateInstanceCustomExternalAccess,
    deleteInstanceCustomExternalAccess,
    assignSkillToInstance,
    unassignSkillFromInstance,
    syncInstanceSkills,
    openShell,
    currentUser,
    error,
    actionError,
    updatingExternalAccessId,
  } = useAppData();
  const isViewer = isReadOnlyUser(currentUser);

  const instance = instances.find((item) => item.id === instanceId);

  if (!instance) {
    return (
      <section className="panel">
        <div className="panel-heading">
          <h2>Container Not Found</h2>
          <p>This instance could not be found in the current dashboard state.</p>
        </div>
        <Link to="/containers" className="sidebar-link">Back to Containers</Link>
      </section>
    );
  }

  const currentInstance = instance;
  const dashboardAccess = currentInstance.externalAccess.find((access) => access.kind === "dashboard");
  const externalAccessUrl = dashboardAccess?.enabled && currentInstance.canOpenDashboard
    ? getAccessUrl(currentInstance, dashboardAccess)
    : null;

  async function handleDelete() {
    const confirmed = window.confirm(`Delete container "${currentInstance.name}"?`);
    if (!confirmed) {
      return;
    }

    const removeData = window.confirm(`Also delete the managed state volume for "${currentInstance.name}"?`);
    await deleteInstance(currentInstance.id, removeData);
  }

  return (
    <>
      <PageHeader
        eyebrow="Container Detail"
        title={currentInstance.name}
        stats={[
          { label: "Status", value: currentInstance.status, tone: "accent" },
          { label: "Custom Routes", value: currentInstance.externalAccess.filter((access) => access.kind === "custom").length },
        ]}
      />

      <section className="panel">
        <div className="panel-heading">
          <h2>Instance Details</h2>
          <p>Perform the same actions available on the Containers page without losing the log context.</p>
        </div>
        <div className="stack">
          <article className="instance-card">
            <div>
              <div className="instance-title-row">
                <h3>{currentInstance.name}</h3>
                <span className={`status-chip status-${currentInstance.status}`}>{currentInstance.status}</span>
              </div>
              <p>{currentInstance.image}</p>
              <p>OpenClaw: {currentInstance.openClawVersion ?? "Unavailable"}</p>
              <p>Container: {currentInstance.containerName}</p>
              <p>Dashboard: {externalAccessUrl ? <a href={externalAccessUrl} target="_blank" rel="noreferrer">{externalAccessUrl}</a> : "Disabled"}</p>
              <p>Custom routes: {currentInstance.externalAccess.filter((access) => access.kind === "custom").length}</p>
              <p>Mounts: {currentInstance.mounts.length ? currentInstance.mounts.map((mount) => `${mount.source} -> ${mount.target}`).join(", ") : "none"}</p>
            </div>
            <div className="button-row">
              <button onClick={() => openShell(currentInstance)} disabled={isViewer || currentInstance.status !== "running"}>Shell</button>
              <button onClick={() => startInstance(currentInstance.id)} disabled={isViewer}>Start</button>
              <button onClick={() => stopInstance(currentInstance.id)} disabled={isViewer}>Stop</button>
              <button onClick={() => restartInstance(currentInstance.id)} disabled={isViewer}>Restart</button>
              <button className="danger" onClick={() => void handleDelete()} disabled={isViewer}>Delete</button>
            </div>
          </article>
        </div>
      </section>

      <ExternalAccessPanel
        instance={currentInstance}
        readOnly={isViewer}
        savingKey={updatingExternalAccessId}
        onSaveDashboard={updateInstanceExternalAccess}
        onCreateCustom={createInstanceCustomExternalAccess}
        onUpdateCustom={updateInstanceCustomExternalAccess}
        onDeleteCustom={deleteInstanceCustomExternalAccess}
      />

      <InstanceSkillsPanel
        instance={currentInstance}
        skills={skills}
        readOnly={isViewer}
        syncingKey={syncingInstanceSkillId}
        onAssign={assignSkillToInstance}
        onUnassign={unassignSkillFromInstance}
        onSync={syncInstanceSkills}
      />

      <InstanceLogsPanel instanceId={currentInstance.id} />

      {(error || actionError) && <p className="error-banner">{actionError ?? error}</p>}
    </>
  );
}
