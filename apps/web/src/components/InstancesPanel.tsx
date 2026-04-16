import { Link } from "@tanstack/react-router";
import type { Instance } from "../types";
import { getAccessUrl } from "../utils/externalAccess";

type Props = {
  instances: Instance[];
  onStart: (id: string) => Promise<void>;
  onStop: (id: string) => Promise<void>;
  onRestart: (id: string) => Promise<void>;
  onDelete: (id: string, removeData?: boolean) => Promise<void>;
  onOpenShell: (instance: Instance) => void;
  readOnly?: boolean;
};

function getExternalAccessUrl(instance: Instance) {
  const dashboardAccess = instance.externalAccess.find((access) => access.kind === "dashboard");

  if (!dashboardAccess?.enabled || !instance.canOpenDashboard) {
    return null;
  }

  return getAccessUrl(instance, dashboardAccess);
}

export function InstancesPanel({ instances, onStart, onStop, onRestart, onDelete, onOpenShell, readOnly = false }: Props) {
  async function handleDelete(instance: Instance) {
    const confirmed = window.confirm(`Delete container "${instance.name}"?`);

    if (!confirmed) {
      return;
    }

    const removeData = window.confirm(`Also delete the managed /config and /data volumes for "${instance.name}"?`);

    await onDelete(instance.id, removeData);
  }

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>Managed Containers</h2>
        <p>Inspect status, bind mounts, and lifecycle controls for each OpenClaw instance.</p>
      </div>
      <div className="stack">
        {instances.map((instance) => {
          const externalAccessUrl = getExternalAccessUrl(instance);
          const customRouteCount = instance.externalAccess.filter((access) => access.kind === "custom").length;

          return (
            <article className="instance-card" key={instance.id}>
              <div>
              <div className="instance-title-row">
                <h3>
                  <Link to="/containers/$instanceId" params={{ instanceId: instance.id }} className="instance-link">
                    {instance.name}
                  </Link>
                </h3>
                <span className={`status-chip status-${instance.status}`}>{instance.status}</span>
              </div>
              <p>{instance.image}</p>
              <p>OpenClaw: {instance.openClawVersion ?? "Unavailable"}</p>
              <p>Container: {instance.containerName}</p>
              <p>Dashboard: {externalAccessUrl ? <a href={externalAccessUrl} target="_blank" rel="noreferrer">{externalAccessUrl}</a> : "Disabled"}</p>
              <p>Custom routes: {customRouteCount}</p>
              <p>Mounts: {instance.mounts.length ? instance.mounts.map((mount) => `${mount.source} -> ${mount.target}`).join(", ") : "none"}</p>
              </div>
              <div className="button-row">
                <button onClick={() => onOpenShell(instance)} disabled={readOnly || instance.status !== "running"}>Shell</button>
                <button onClick={() => onStart(instance.id)} disabled={readOnly}>Start</button>
                <button onClick={() => onStop(instance.id)} disabled={readOnly}>Stop</button>
                <button onClick={() => onRestart(instance.id)} disabled={readOnly}>Restart</button>
                <button className="danger" onClick={() => handleDelete(instance)} disabled={readOnly}>Delete</button>
              </div>
            </article>
          );
        })}
        {!instances.length && <p className="empty-state">No OpenClaw containers are managed yet.</p>}
      </div>
    </section>
  );
}
