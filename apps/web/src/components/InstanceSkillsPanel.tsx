import type { Instance, SharedSkill } from "../types";

type Props = {
  instance: Instance;
  skills: SharedSkill[];
  readOnly?: boolean;
  syncingKey?: string | null;
  onAssign: (instanceId: string, skillId: string) => Promise<void>;
  onUnassign: (instanceId: string, skillId: string) => Promise<void>;
  onSync: (instanceId: string) => Promise<void>;
};

export function InstanceSkillsPanel({ instance, skills, readOnly = false, syncingKey, onAssign, onUnassign, onSync }: Props) {
  const assignedSkills = skills.filter((skill) => skill.assignedInstanceIds?.includes(instance.id));
  const availableSkills = skills.filter((skill) => !skill.assignedInstanceIds?.includes(instance.id));

  return (
    <section className="panel">
      <div className="panel-heading-row">
        <div>
          <h2>Shared Skills</h2>
          <p>Control which shared skills are symlinked into this container&apos;s OpenClaw workspace.</p>
        </div>
        <button onClick={() => onSync(instance.id)} disabled={readOnly || syncingKey === instance.id}>
          {syncingKey === instance.id ? "Syncing..." : "Sync Links"}
        </button>
      </div>

      <div className="skill-two-column">
        <div className="stack">
          <div className="panel-heading">
            <h3>Assigned</h3>
            <p>{assignedSkills.length ? "These skills are currently visible to this instance." : "No shared skills are assigned yet."}</p>
          </div>
          {assignedSkills.map((skill) => {
            const busy = syncingKey === `${instance.id}:${skill.id}`;

            return (
              <article className="skill-card compact" key={skill.id}>
                <div>
                  <div className="instance-title-row">
                    <h3>{skill.name}</h3>
                    {!skill.exists && <span className="status-chip status-error">Missing Files</span>}
                  </div>
                  <p>{skill.description || "No description provided."}</p>
                  <p>Folder: {skill.directoryName}</p>
                </div>
                <div className="button-row">
                  <button className="danger" onClick={() => onUnassign(instance.id, skill.id)} disabled={readOnly || busy}>
                    {busy ? "Updating..." : "Remove"}
                  </button>
                </div>
              </article>
            );
          })}
        </div>

        <div className="stack">
          <div className="panel-heading">
            <h3>Available</h3>
            <p>{availableSkills.length ? "Assign additional shared skills to this instance." : "No unassigned shared skills are available."}</p>
          </div>
          {availableSkills.map((skill) => {
            const busy = syncingKey === `${instance.id}:${skill.id}`;

            return (
              <article className="skill-card compact" key={skill.id}>
                <div>
                  <div className="instance-title-row">
                    <h3>{skill.name}</h3>
                    {!skill.exists && <span className="status-chip status-error">Missing Files</span>}
                  </div>
                  <p>{skill.description || "No description provided."}</p>
                  <p>Folder: {skill.directoryName}</p>
                </div>
                <div className="button-row">
                  <button onClick={() => onAssign(instance.id, skill.id)} disabled={readOnly || busy || !skill.exists}>
                    {busy ? "Updating..." : "Assign"}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
