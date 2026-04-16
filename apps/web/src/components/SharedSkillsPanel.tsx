import { useState, type ChangeEvent, type FormEvent } from "react";

import type { Instance, SharedSkill } from "../types";

type Props = {
  skills: SharedSkill[];
  instances: Instance[];
  submittingSkill: boolean;
  updatingSkillId?: string | null;
  deletingSkillId?: string | null;
  syncingInstanceSkillId?: string | null;
  onCreateSkill: (payload: FormData) => Promise<void>;
  onUpdateSkill: (id: string, payload: { name: string; description?: string }) => Promise<void>;
  onReplaceArchive: (id: string, payload: FormData) => Promise<void>;
  onDeleteSkill: (id: string) => Promise<void>;
  onAssignSkill: (instanceId: string, skillId: string) => Promise<void>;
  onUnassignSkill: (instanceId: string, skillId: string) => Promise<void>;
};

function buildArchivePayload(file: File) {
  const payload = new FormData();
  payload.append("archive", file);
  return payload;
}

type SkillCardProps = {
  skill: SharedSkill;
  instances: Instance[];
  updatingSkillId?: string | null;
  deletingSkillId?: string | null;
  syncingInstanceSkillId?: string | null;
  onUpdateSkill: (id: string, payload: { name: string; description?: string }) => Promise<void>;
  onReplaceArchive: (id: string, payload: FormData) => Promise<void>;
  onDeleteSkill: (id: string) => Promise<void>;
  onAssignSkill: (instanceId: string, skillId: string) => Promise<void>;
  onUnassignSkill: (instanceId: string, skillId: string) => Promise<void>;
};

function SkillCard({
  skill,
  instances,
  updatingSkillId,
  deletingSkillId,
  syncingInstanceSkillId,
  onUpdateSkill,
  onReplaceArchive,
  onDeleteSkill,
  onAssignSkill,
  onUnassignSkill,
}: SkillCardProps) {
  const [name, setName] = useState(skill.name);
  const [description, setDescription] = useState(skill.description ?? "");
  const busy = updatingSkillId === skill.id || deletingSkillId === skill.id;

  async function handleUpdate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await onUpdateSkill(skill.id, {
      name,
      description: description.trim() || undefined,
    });
  }

  async function handleArchiveChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    await onReplaceArchive(skill.id, buildArchivePayload(file));
    event.target.value = "";
  }

  async function handleDelete() {
    const confirmed = window.confirm(`Delete shared skill "${skill.name}"?`);

    if (!confirmed) {
      return;
    }

    await onDeleteSkill(skill.id);
  }

  return (
    <article className="skill-card" key={skill.id}>
      <div className="skill-card-main">
        <div className="instance-title-row">
          <h3>{skill.name}</h3>
          <span className={`status-chip ${skill.exists ? "status-running" : "status-error"}`}>
            {skill.exists ? "Ready" : "Missing Files"}
          </span>
          <span className="status-chip status-created">{skill.assignmentCount ?? 0} Assigned</span>
        </div>
        <p>{skill.description || "No description provided."}</p>
        <p>Folder: {skill.directoryName}</p>
        <p>Archive updates keep this exact folder name so OpenClaw can discover the skill.</p>
      </div>

      <form className="stack skill-edit-form" onSubmit={(event) => void handleUpdate(event)}>
        <div className="form-grid">
          <label>
            Name
            <input value={name} onChange={(event) => setName(event.target.value)} disabled={busy} />
          </label>
          <label>
            Description
            <input value={description} onChange={(event) => setDescription(event.target.value)} disabled={busy} />
          </label>
        </div>
        <div className="button-row">
          <button type="submit" disabled={busy}>{updatingSkillId === skill.id ? "Saving..." : "Save"}</button>
          <label className="button-link file-button">
            Replace Archive
            <input type="file" accept=".skill,.zip,application/zip" onChange={(event) => void handleArchiveChange(event)} disabled={busy} />
          </label>
          <button type="button" className="danger" onClick={() => void handleDelete()} disabled={busy}>
            {deletingSkillId === skill.id ? "Deleting..." : "Delete"}
          </button>
        </div>
      </form>

      <div className="stack">
        <div className="panel-heading">
          <h3>Assignments</h3>
          <p>Assign or remove this skill from specific containers.</p>
        </div>
        {instances.map((instance) => {
          const assigned = skill.assignedInstanceIds?.includes(instance.id);
          const assignmentBusy = syncingInstanceSkillId === `${instance.id}:${skill.id}`;

          return (
            <div className="assignment-row" key={instance.id}>
              <div>
                <strong>{instance.name}</strong>
                <p>{instance.containerName}</p>
              </div>
              <button
                className={assigned ? "danger" : ""}
                onClick={() => (assigned ? onUnassignSkill(instance.id, skill.id) : onAssignSkill(instance.id, skill.id))}
                disabled={assignmentBusy || !skill.exists}
              >
                {assignmentBusy ? "Updating..." : assigned ? "Remove" : "Assign"}
              </button>
            </div>
          );
        })}
      </div>
    </article>
  );
}

export function SharedSkillsPanel({
  skills,
  instances,
  submittingSkill,
  updatingSkillId,
  deletingSkillId,
  syncingInstanceSkillId,
  onCreateSkill,
  onUpdateSkill,
  onReplaceArchive,
  onDeleteSkill,
  onAssignSkill,
  onUnassignSkill,
}: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [archive, setArchive] = useState<File | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!archive) {
      return;
    }

    const payload = new FormData();
    payload.append("name", name);
    if (description.trim()) {
      payload.append("description", description.trim());
    }
    payload.append("archive", archive);
    await onCreateSkill(payload);
    setName("");
    setDescription("");
    setArchive(null);
    setShowCreateModal(false);
  }

  return (
    <>
      <section className="panel">
        <div className="panel-heading">
          <div className="panel-heading-row">
            <div>
              <h2>Shared Skill Catalog</h2>
              <p>{skills.length ? "Manage skill files, metadata, and container assignments." : "No shared skills have been uploaded yet."}</p>
            </div>
            <div className="button-row">
              <button type="button" onClick={() => setShowCreateModal(true)}>
                Add Skill
              </button>
            </div>
          </div>
        </div>
        <div className="stack">
          {skills.map((skill) => (
            <SkillCard
              key={skill.id}
              skill={skill}
              instances={instances}
              updatingSkillId={updatingSkillId}
              deletingSkillId={deletingSkillId}
              syncingInstanceSkillId={syncingInstanceSkillId}
              onUpdateSkill={onUpdateSkill}
              onReplaceArchive={onReplaceArchive}
              onDeleteSkill={onDeleteSkill}
              onAssignSkill={onAssignSkill}
              onUnassignSkill={onUnassignSkill}
            />
          ))}
        </div>
      </section>

      {showCreateModal ? (
        <div className="access-modal-backdrop" role="presentation" onClick={() => setShowCreateModal(false)}>
          <div className="access-modal" role="dialog" aria-modal="true" aria-labelledby="add-skill-title" onClick={(event) => event.stopPropagation()}>
            <form className="stack" onSubmit={(event) => void handleCreate(event)}>
              <div className="panel-heading">
                <h3 id="add-skill-title">Add Skill</h3>
                <p>Upload a `.skill` or `.zip` archive. Clawject will unpack it into a folder named exactly after the skill.</p>
              </div>
              <label>
                Skill Name
                <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Halo PSA" required disabled={submittingSkill} />
              </label>
              <label>
                Description
                <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Optional notes for operators" disabled={submittingSkill} />
              </label>
              <label>
                Archive
                <input
                  type="file"
                  accept=".skill,.zip,application/zip"
                  required
                  disabled={submittingSkill}
                  onChange={(event) => setArchive(event.target.files?.[0] ?? null)}
                />
              </label>
              <div className="button-row">
                <button type="submit" disabled={submittingSkill || !archive}>
                  {submittingSkill ? "Uploading..." : "Upload Skill"}
                </button>
                <button type="button" className="danger" onClick={() => setShowCreateModal(false)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
