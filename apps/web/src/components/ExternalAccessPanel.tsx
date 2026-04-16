import { FormEvent, useEffect, useMemo, useState } from "react";

import type { Instance, InstanceExternalAccess } from "../types";
import { getAccessUrl, getSuggestedOrigin } from "../utils/externalAccess";

type Props = {
  instance: Instance;
  readOnly?: boolean;
  savingKey?: string | null;
  onSaveDashboard: (
    instanceId: string,
    payload: { enabled: boolean; allowedOrigins?: string[]; targetPort?: number },
  ) => Promise<void>;
  onCreateCustom: (
    instanceId: string,
    payload: { name: string; subPath: string; enabled?: boolean; allowedOrigins?: string[]; targetPort: number },
  ) => Promise<void>;
  onUpdateCustom: (
    instanceId: string,
    accessId: string,
    payload: { name: string; subPath: string; enabled: boolean; allowedOrigins?: string[]; targetPort: number },
  ) => Promise<void>;
  onDeleteCustom: (instanceId: string, accessId: string) => Promise<void>;
};

function CustomAccessEditor({
  instance,
  access,
  saving,
  readOnly,
  onSave,
  onDelete,
}: {
  instance: Instance;
  access: InstanceExternalAccess;
  saving: boolean;
  readOnly: boolean;
  onSave: Props["onUpdateCustom"];
  onDelete: Props["onDeleteCustom"];
}) {
  const [name, setName] = useState(access.name);
  const [subPath, setSubPath] = useState(access.subPath);
  const [targetPort, setTargetPort] = useState(String(access.targetPort));
  const [enabled, setEnabled] = useState(access.enabled);

  useEffect(() => {
    setName(access.name);
    setSubPath(access.subPath);
    setTargetPort(String(access.targetPort));
    setEnabled(access.enabled);
  }, [access.id, access.name, access.subPath, access.targetPort, access.enabled]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    await onSave(instance.id, access.id, {
      name,
      subPath,
      enabled,
      allowedOrigins: enabled ? [getSuggestedOrigin()] : [],
      targetPort: Number(targetPort),
    });
  }

  return (
    <form className="skill-edit-form stack" onSubmit={handleSubmit}>
      <label>
        Name
        <input value={name} onChange={(event) => setName(event.target.value)} disabled={readOnly || saving} />
      </label>
      <label>
        Sub Path
        <input value={subPath} onChange={(event) => setSubPath(event.target.value)} disabled={readOnly || saving} />
      </label>
      <label>
        Target Port
        <input value={targetPort} onChange={(event) => setTargetPort(event.target.value)} inputMode="numeric" disabled={readOnly || saving} />
      </label>
      <label className="checkbox-row">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} disabled={readOnly || saving} />
        <span>Enabled</span>
      </label>
      <p>URL: <a href={getAccessUrl(instance, access) ?? ""} target="_blank" rel="noreferrer">{getAccessUrl(instance, access)}</a></p>
      <div className="button-row">
        <button type="submit" disabled={readOnly || saving}>{saving ? "Saving..." : "Save"}</button>
        <button type="button" className="danger" onClick={() => void onDelete(instance.id, access.id)} disabled={readOnly || saving}>Delete</button>
      </div>
    </form>
  );
}

export function ExternalAccessPanel({
  instance,
  readOnly = false,
  savingKey,
  onSaveDashboard,
  onCreateCustom,
  onUpdateCustom,
  onDeleteCustom,
}: Props) {
  const dashboardAccess = useMemo(
    () => instance.externalAccess.find((access) => access.kind === "dashboard"),
    [instance.externalAccess],
  );
  const customAccesses = useMemo(
    () => instance.externalAccess.filter((access) => access.kind === "custom"),
    [instance.externalAccess],
  );
  const [dashboardEnabled, setDashboardEnabled] = useState(dashboardAccess?.enabled ?? false);
  const [dashboardTargetPort, setDashboardTargetPort] = useState(String(dashboardAccess?.targetPort ?? 18789));
  const [name, setName] = useState("");
  const [subPath, setSubPath] = useState("");
  const [targetPort, setTargetPort] = useState("3000");

  useEffect(() => {
    setDashboardEnabled(dashboardAccess?.enabled ?? false);
    setDashboardTargetPort(String(dashboardAccess?.targetPort ?? 18789));
  }, [dashboardAccess?.enabled, dashboardAccess?.targetPort, instance.id]);

  async function handleDashboardSubmit(event: FormEvent) {
    event.preventDefault();
    await onSaveDashboard(instance.id, {
      enabled: dashboardEnabled,
      allowedOrigins: dashboardEnabled ? [getSuggestedOrigin()] : [],
      targetPort: Number(dashboardTargetPort),
    });
  }

  async function handleCreateCustom(event: FormEvent) {
    event.preventDefault();
    await onCreateCustom(instance.id, {
      name,
      subPath,
      enabled: true,
      allowedOrigins: [getSuggestedOrigin()],
      targetPort: Number(targetPort),
    });
    setName("");
    setSubPath("");
    setTargetPort("3000");
  }

  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>External Access</h2>
        <p>Manage the fixed dashboard route and add custom per-instance routes under the instance ID prefix.</p>
      </div>

      <form className="stack compact-form" onSubmit={handleDashboardSubmit}>
        <h3>Dashboard</h3>
        <label className="checkbox-row">
          <input type="checkbox" checked={dashboardEnabled} onChange={(event) => setDashboardEnabled(event.target.checked)} disabled={readOnly || savingKey === instance.id} />
          <span>Enable external dashboard access</span>
        </label>
        <label>
          Target Port
          <input value={dashboardTargetPort} onChange={(event) => setDashboardTargetPort(event.target.value)} inputMode="numeric" disabled={readOnly || savingKey === instance.id} />
        </label>
        <p>
          URL: {dashboardAccess
            ? (dashboardEnabled
              ? (instance.canOpenDashboard
                ? <a href={getAccessUrl(instance, dashboardAccess) ?? ""} target="_blank" rel="noreferrer">{getAccessUrl(instance, dashboardAccess)}</a>
                : "hidden without dashboard access")
              : "disabled")
            : "unavailable"}
        </p>
        <div className="button-row">
          <button type="submit" disabled={readOnly || savingKey === instance.id}>{savingKey === instance.id ? "Saving..." : "Save Dashboard"}</button>
        </div>
      </form>

      <div className="stack">
        <div className="panel-heading">
          <h3>Custom Routes</h3>
          <p>Custom routes always use the pattern `/{instance.id}/sub-path`. The `openclaw` sub path is reserved for the dashboard.</p>
        </div>

        <form className="skill-edit-form stack" onSubmit={handleCreateCustom}>
          <label>
            Name
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="App UI" disabled={readOnly || savingKey === instance.id} />
          </label>
          <label>
            Sub Path
            <input value={subPath} onChange={(event) => setSubPath(event.target.value)} placeholder="app-ui" disabled={readOnly || savingKey === instance.id} />
          </label>
          <label>
            Target Port
            <input value={targetPort} onChange={(event) => setTargetPort(event.target.value)} inputMode="numeric" disabled={readOnly || savingKey === instance.id} />
          </label>
          <div className="button-row">
            <button type="submit" disabled={readOnly || savingKey === instance.id}>{savingKey === instance.id ? "Saving..." : "Add Route"}</button>
          </div>
        </form>

        {customAccesses.map((access) => (
          <CustomAccessEditor
            key={access.id}
            instance={instance}
            access={access}
            readOnly={readOnly}
            saving={savingKey === `${instance.id}:${access.id}`}
            onSave={onUpdateCustom}
            onDelete={onDeleteCustom}
          />
        ))}

        {!customAccesses.length && <p className="empty-state">No custom external routes have been added yet.</p>}
      </div>
    </section>
  );
}
