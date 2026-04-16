import { useState } from "react";

import { InstanceForm } from "../components/InstanceForm";
import { InstancesPanel } from "../components/InstancesPanel";
import { PageHeader } from "../components/PageHeader";
import { useAppData } from "../context/AppDataContext";

function isReadOnlyUser(currentUser: ReturnType<typeof useAppData>["currentUser"]) {
  if (!currentUser || currentUser.user.isOwner) {
    return false;
  }

  const hasAdminRole = currentUser.roles.some((role) => role.id === "builtin-admin");
  const hasViewerRole = currentUser.roles.some((role) => role.id === "builtin-viewer");
  return hasViewerRole && !hasAdminRole;
}

export function ContainersPage() {
  const [wizardOpen, setWizardOpen] = useState(false);
  const {
    instances,
    drives,
    driveTemplates,
    images,
    imagesLoading,
    imageError,
    submittingInstance,
    createInstance,
    startInstance,
    stopInstance,
    restartInstance,
    deleteInstance,
    openShell,
    currentUser,
    error,
    actionError,
  } = useAppData();
  const runningCount = instances.filter((instance) => instance.status === "running").length;
  const stoppedCount = Math.max(instances.length - runningCount, 0);
  const canCreateInstances = currentUser?.effectiveGlobalPermissions.includes("instances.create") ?? false;
  const isViewer = isReadOnlyUser(currentUser);

  return (
    <>
      <PageHeader
        eyebrow="Containers"
        title="Container Management"
        stats={[
          { label: "Running", value: runningCount, tone: "accent" },
          { label: "Stopped", value: stoppedCount },
        ]}
        action={(
          <button type="button" onClick={() => setWizardOpen((current) => !current)} disabled={!canCreateInstances}>
            {wizardOpen ? "Close Wizard" : "New Instance"}
          </button>
        )}
      />

      {wizardOpen && canCreateInstances ? (
        <InstanceForm
          onCreate={createInstance}
          onClose={() => setWizardOpen(false)}
          installedImages={images?.installed ?? []}
          drives={drives}
          driveTemplates={driveTemplates}
          imagesLoading={imagesLoading}
          submitting={submittingInstance}
        />
      ) : null}

      <InstancesPanel
        instances={instances}
        onStart={startInstance}
        onStop={stopInstance}
        onRestart={restartInstance}
        onDelete={deleteInstance}
        onOpenShell={openShell}
        readOnly={isViewer}
      />

      {(error || actionError || imageError) && <p className="error-banner">{actionError ?? imageError ?? error}</p>}
    </>
  );
}
