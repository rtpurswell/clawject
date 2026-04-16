import { useState, type FormEvent } from "react";

import { PageHeader } from "../components/PageHeader";
import { useAppData } from "../context/AppDataContext";

export function DrivesPage() {
  const {
    drives,
    driveTemplates,
    createDriveTemplate,
    createDriveTemplateFromDrive,
    deleteDrive,
    deleteDriveTemplate,
    deletingDriveKey,
    deletingDriveTemplateKey,
    creatingDriveTemplate,
    convertingDriveTemplate,
    error,
    actionError,
  } = useAppData();
  const [templateName, setTemplateName] = useState("");
  const [archive, setArchive] = useState<File | null>(null);
  const [convertTemplateName, setConvertTemplateName] = useState("");
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [sourceDriveKey, setSourceDriveKey] = useState<string | null>(null);

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!archive) {
      return;
    }

    const payload = new FormData();
    payload.append("name", templateName);
    payload.append("archive", archive);

    await createDriveTemplate(payload);
    setTemplateName("");
    setArchive(null);
    setShowUploadModal(false);
  }

  async function handleConvert(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!sourceDriveKey) {
      return;
    }

    await createDriveTemplateFromDrive({
      name: convertTemplateName,
      driveKey: sourceDriveKey,
    });
    setConvertTemplateName("");
    setSourceDriveKey(null);
  }

  return (
    <>
      <PageHeader
        eyebrow="Drives"
        title="Drive Management"
        stats={[
          { label: "Total Drives", value: drives.length, tone: "accent" },
          { label: "Templates", value: driveTemplates.length },
        ]}
      />

      <section className="stack">
        <section className="panel">
          <div className="panel-heading">
            <div className="panel-heading-row">
              <div>
                <h2>Template Catalog</h2>
                <p>{driveTemplates.length ? "Templates seed brand new drives during instance creation." : "No drive templates are available yet."}</p>
              </div>
              <div className="button-row">
                <button type="button" onClick={() => setShowUploadModal(true)}>
                  Upload Template
                </button>
              </div>
            </div>
          </div>
          <div className="stack">
            {driveTemplates.map((template) => (
              <article key={template.key} className="instance-card">
                <div>
                  <div className="instance-title-row">
                    <h3>{template.label}</h3>
                    <span className="status-chip status-created">{template.source}</span>
                    <span className="status-chip status-created">{template.kind}</span>
                  </div>
                  <p>Volume: {template.volumeName ?? "missing"}</p>
                  <p>Mount: {template.mountPath ?? "/home/node/.openclaw"}</p>
                </div>
                {template.source === "custom" ? (
                  <div className="button-row">
                    <button
                      className="danger"
                      onClick={() => deleteDriveTemplate(template.key)}
                      disabled={deletingDriveTemplateKey === template.key}
                    >
                      {deletingDriveTemplateKey === template.key ? "Deleting..." : "Delete Template"}
                    </button>
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <h2>Drive Catalog</h2>
            <p>{drives.length ? "Uploaded drives can be reused, and shared drives can be attached to multiple containers as long as only one is running at a time." : "No drives are available yet."}</p>
          </div>
          <div className="stack">
            {drives.map((drive) => (
              <article key={drive.key} className="instance-card">
                <div>
                  <div className="instance-title-row">
                    <h3>{drive.label}</h3>
                    <span className={`status-chip ${drive.status === "attached" ? "status-running" : "status-created"}`}>
                      {drive.status}
                    </span>
                    <span className="status-chip status-created">{drive.kind}</span>
                  </div>
                  <p>Volume: {drive.volumeName ?? "missing"}</p>
                  <p>Mount: {drive.mountPath ?? "/home/node/.openclaw"}</p>
                  <p>Attachments: {drive.attachmentCount ?? 0}</p>
                  <p>Containers: {drive.attachedContainerNames?.length ? drive.attachedContainerNames.join(", ") : "Not attached"}</p>
                </div>
                <div className="button-row">
                  <button
                    type="button"
                    onClick={() => {
                      setSourceDriveKey(drive.key);
                      setConvertTemplateName("");
                    }}
                  >
                    Create Template
                  </button>
                  {drive.status !== "attached" ? (
                    <button
                      className="danger"
                      onClick={() => deleteDrive(drive.key)}
                      disabled={deletingDriveKey === drive.key}
                    >
                      {deletingDriveKey === drive.key ? "Deleting..." : "Delete Drive"}
                    </button>
                  ) : null}
                </div>
              </article>
            ))}
            {!drives.length && <p className="empty-state">No managed drives are available yet.</p>}
          </div>
        </section>
      </section>

      {showUploadModal ? (
        <div className="access-modal-backdrop" role="presentation" onClick={() => setShowUploadModal(false)}>
          <div className="access-modal" role="dialog" aria-modal="true" aria-labelledby="upload-template-title" onClick={(event) => event.stopPropagation()}>
            <form className="stack" onSubmit={(event) => void handleUpload(event)}>
              <div className="panel-heading">
                <h3 id="upload-template-title">Upload Template</h3>
                <p>Upload a `.zip` archive and Clawject will unpack it into a reusable drive template mounted at `/home/node/.openclaw`.</p>
              </div>
              <label>
                Template Name
                <input
                  value={templateName}
                  onChange={(event) => setTemplateName(event.target.value)}
                  placeholder="ubuntu-dev-base"
                  required
                  disabled={creatingDriveTemplate}
                />
              </label>
              <label>
                Archive
                <input
                  type="file"
                  accept=".zip,application/zip"
                  required
                  disabled={creatingDriveTemplate}
                  onChange={(event) => setArchive(event.target.files?.[0] ?? null)}
                />
              </label>
              <div className="button-row">
                <button type="submit" disabled={creatingDriveTemplate || !archive}>
                  {creatingDriveTemplate ? "Uploading..." : "Upload Template"}
                </button>
                <button type="button" className="danger" onClick={() => setShowUploadModal(false)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {sourceDriveKey ? (
        <div className="access-modal-backdrop" role="presentation" onClick={() => setSourceDriveKey(null)}>
          <div className="access-modal" role="dialog" aria-modal="true" aria-labelledby="create-template-title" onClick={(event) => event.stopPropagation()}>
            <form className="stack" onSubmit={(event) => void handleConvert(event)}>
              <div className="panel-heading">
                <h3 id="create-template-title">Create Template From Drive</h3>
                <p>
                  Save the contents of {drives.find((drive) => drive.key === sourceDriveKey)?.label ?? "this drive"} as a reusable template.
                </p>
              </div>
              <label>
                Template Name
                <input
                  value={convertTemplateName}
                  onChange={(event) => setConvertTemplateName(event.target.value)}
                  placeholder="staging-with-tools"
                  required
                  disabled={convertingDriveTemplate}
                />
              </label>
              <div className="button-row">
                <button type="submit" disabled={convertingDriveTemplate || !sourceDriveKey}>
                  {convertingDriveTemplate ? "Converting..." : "Create Template"}
                </button>
                <button type="button" className="danger" onClick={() => setSourceDriveKey(null)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {(error || actionError) && <p className="error-banner">{actionError ?? error}</p>}
    </>
  );
}
