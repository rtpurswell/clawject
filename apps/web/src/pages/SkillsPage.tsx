import { PageHeader } from "../components/PageHeader";
import { SharedSkillsPanel } from "../components/SharedSkillsPanel";
import { useAppData } from "../context/AppDataContext";

export function SkillsPage() {
  const {
    skills,
    instances,
    submittingSkill,
    updatingSkillId,
    deletingSkillId,
    syncingInstanceSkillId,
    createSkill,
    updateSkill,
    replaceSkillArchive,
    deleteSkill,
    assignSkillToInstance,
    unassignSkillFromInstance,
    error,
    actionError,
  } = useAppData();
  const connectedInstances = new Set(
    skills.flatMap((skill) => skill.assignedInstanceIds ?? []),
  ).size;

  return (
    <>
      <PageHeader
        eyebrow="Skills"
        title="Skill Management"
        stats={[
          { label: "Total Skills", value: skills.length },
          { label: "Connected Instances", value: connectedInstances, tone: "accent" },
        ]}
      />

      <SharedSkillsPanel
        skills={skills}
        instances={instances}
        submittingSkill={submittingSkill}
        updatingSkillId={updatingSkillId}
        deletingSkillId={deletingSkillId}
        syncingInstanceSkillId={syncingInstanceSkillId}
        onCreateSkill={createSkill}
        onUpdateSkill={updateSkill}
        onReplaceArchive={replaceSkillArchive}
        onDeleteSkill={deleteSkill}
        onAssignSkill={assignSkillToInstance}
        onUnassignSkill={unassignSkillFromInstance}
      />

      {(error || actionError) && <p className="error-banner">{actionError ?? error}</p>}
    </>
  );
}
