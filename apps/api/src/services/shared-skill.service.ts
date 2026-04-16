import AdmZip from "adm-zip";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { v4 as uuid } from "uuid";
import { z } from "zod";

import { env } from "../config/env.js";
import type { OpenClawInstance, SharedSkill, SharedSkillSummary } from "../types.js";
import { runHelperContainer } from "./docker.service.js";
import { OPENCLAW_HOME_MOUNT_PATH } from "./drive.service.js";
import {
  deleteInstanceSkillAssignment,
  deleteStoredSharedSkill,
  getStoredInstanceById,
  getStoredSharedSkillById,
  getStoredSharedSkillByName,
  listStoredAssignmentsForInstance,
  listStoredInstanceSkillAssignments,
  listStoredInstances,
  listStoredSharedSkills,
  saveInstanceSkillAssignment,
  saveSharedSkill,
} from "../utils/database.js";

const skillNameSchema = z.string()
  .trim()
  .min(2)
  .max(120)
  .refine((value) => !/[\/\\\0]/.test(value), "Skill names cannot contain slashes.");

const sharedSkillDirectoryNameSchema = z.string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9](?:[a-z0-9._-]{0,118}[a-z0-9])?$/i, "Shared skill directories must use only letters, numbers, dots, underscores, and hyphens.")
  .refine((value) => value !== "." && value !== "..", "Shared skill directories cannot be . or ..")
  .refine((value) => !value.includes(".."), "Shared skill directories cannot contain ..");

const legacySharedSkillDirectoryNameSchema = z.string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[\/\\\0]/.test(value), "Shared skill directories cannot contain slashes.")
  .refine((value) => value !== "." && value !== "..", "Shared skill directories cannot be . or ..");

export const createSharedSkillSchema = z.object({
  name: skillNameSchema,
  description: z.string().trim().max(500).optional(),
});

export const updateSharedSkillSchema = z.object({
  name: skillNameSchema,
  description: z.string().trim().max(500).optional(),
});

function slugifySkillName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function toSafeSkillDirectoryName(value: string) {
  const directoryName = slugifySkillName(value);

  if (!directoryName) {
    throw new Error("Skill name must contain letters or numbers.");
  }

  return sharedSkillDirectoryNameSchema.parse(directoryName);
}

async function ensureSharedSkillsDirectory() {
  await fs.mkdir(env.SHARED_SKILLS_API_PATH, { recursive: true });
}

function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
}

function toSkillDirectoryPath(directoryName: string) {
  const basePath = path.resolve(env.SHARED_SKILLS_API_PATH);
  const safeDirectoryName = legacySharedSkillDirectoryNameSchema.parse(directoryName);
  const targetPath = path.resolve(basePath, safeDirectoryName);

  if (!targetPath.startsWith(`${basePath}${path.sep}`)) {
    throw new Error(`Shared skill directory resolves outside the shared skills path: ${directoryName}`);
  }

  return targetPath;
}

function getSharedSkillMount(instance: OpenClawInstance) {
  return instance.mounts.find((mount) => mount.source === env.SHARED_SKILLS_VOLUME);
}

function getStateVolume(instance: OpenClawInstance) {
  return instance.mounts.find((mount) => mount.target === OPENCLAW_HOME_MOUNT_PATH && mount.source.startsWith("clawject-"));
}

function getOpenClawHomeForMountTarget(mountTarget: string) {
  return mountTarget;
}

async function getAssignedSkills(instanceId: string) {
  const [assignments, skills] = await Promise.all([
    listStoredAssignmentsForInstance(instanceId),
    listStoredSharedSkills(),
  ]);
  const assignedIds = new Set(assignments.map((assignment) => assignment.skillId));
  return skills.filter((skill) => assignedIds.has(skill.id));
}

async function getAssignmentsBySkillId() {
  const assignments = await listStoredInstanceSkillAssignments();
  const assignmentMap = new Map<string, string[]>();

  for (const assignment of assignments) {
    const existing = assignmentMap.get(assignment.skillId) ?? [];
    existing.push(assignment.instanceId);
    assignmentMap.set(assignment.skillId, existing);
  }

  return assignmentMap;
}

async function syncAssignedInstancesForSkill(skillId: string) {
  const [assignments, instances] = await Promise.all([
    listStoredInstanceSkillAssignments(),
    listStoredInstances(),
  ]);

  const instanceById = new Map(instances.map((instance) => [instance.id, instance]));
  const targetInstances = assignments
    .filter((assignment) => assignment.skillId === skillId)
    .map((assignment) => instanceById.get(assignment.instanceId))
    .filter((instance): instance is OpenClawInstance => Boolean(instance));

  for (const instance of targetInstances) {
    await syncInstanceSkillLinks(instance);
  }
}

function ensureArchiveExtension(filename: string) {
  const lower = filename.toLowerCase();
  return lower.endsWith(".zip") || lower.endsWith(".skill");
}

async function extractArchiveToDirectory(buffer: Buffer, destinationDir: string) {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  const root = path.resolve(destinationDir);

  for (const entry of entries) {
    const entryName = entry.entryName.replace(/\\/g, "/");

    if (!entryName || entryName.startsWith("/")) {
      continue;
    }

    const outputPath = path.resolve(root, entryName);

    if (outputPath !== root && !outputPath.startsWith(`${root}${path.sep}`)) {
      throw new Error(`Archive contains an invalid path: ${entry.entryName}`);
    }

    if (entry.isDirectory) {
      await fs.mkdir(outputPath, { recursive: true });
      continue;
    }

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, entry.getData());
  }
}

async function createSkillDirectoryFromArchive(name: string, archiveBuffer: Buffer) {
  await ensureSharedSkillsDirectory();

  const tempParent = await fs.mkdtemp(path.join(os.tmpdir(), "clawject-skill-"));
  const tempExtractDir = path.join(tempParent, "extract");
  const finalDir = toSkillDirectoryPath(name);

  try {
    await fs.mkdir(tempExtractDir, { recursive: true });
    await extractArchiveToDirectory(archiveBuffer, tempExtractDir);
    await fs.rm(finalDir, { recursive: true, force: true });
    await fs.mkdir(finalDir, { recursive: true });
    await fs.cp(tempExtractDir, finalDir, { recursive: true, force: true });
  } catch (error) {
    await fs.rm(finalDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally {
    await fs.rm(tempParent, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function assertUniqueSkillName(name: string, skillIdToIgnore?: string) {
  const existing = await getStoredSharedSkillByName(name);

  if (existing && existing.id !== skillIdToIgnore) {
    throw new Error(`A shared skill named "${name}" already exists.`);
  }
}

async function assertUniqueSkillDirectoryName(directoryName: string, skillIdToIgnore?: string) {
  const skills = await listStoredSharedSkills();
  const existing = skills.find((skill) => skill.directoryName === directoryName && skill.id !== skillIdToIgnore);

  if (existing) {
    throw new Error(`A shared skill already uses the directory "${directoryName}".`);
  }
}

function mapSkillSummary(
  skill: SharedSkill,
  assignmentMap: Map<string, string[]>,
  exists: boolean,
): SharedSkillSummary {
  const assignedInstanceIds = assignmentMap.get(skill.id) ?? [];

  return {
    ...skill,
    exists,
    assignedInstanceIds,
    assignmentCount: assignedInstanceIds.length,
  };
}

export async function listSharedSkills() {
  await ensureSharedSkillsDirectory();
  const [skills, assignmentMap] = await Promise.all([
    listStoredSharedSkills(),
    getAssignmentsBySkillId(),
  ]);

  return Promise.all(
    skills.map(async (skill) => {
      let exists = true;

      try {
        const directoryPath = toSkillDirectoryPath(skill.directoryName);
        await fs.access(directoryPath);
      } catch {
        exists = false;
      }

      return mapSkillSummary(skill, assignmentMap, exists);
    }),
  );
}

export async function createSharedSkill(input: z.infer<typeof createSharedSkillSchema>, archive: Express.Multer.File) {
  await ensureSharedSkillsDirectory();
  await assertUniqueSkillName(input.name);

  if (!archive || !ensureArchiveExtension(archive.originalname)) {
    throw new Error("Shared skills must be uploaded as a .skill or .zip file.");
  }

  const now = new Date().toISOString();
  const directoryName = toSafeSkillDirectoryName(input.name);
  await assertUniqueSkillDirectoryName(directoryName);
  const skill: SharedSkill = {
    id: uuid(),
    slug: slugifySkillName(input.name),
    name: input.name,
    directoryName,
    description: input.description ?? null,
    createdAt: now,
    updatedAt: now,
  };

  await createSkillDirectoryFromArchive(skill.directoryName, archive.buffer);
  await saveSharedSkill(skill);

  const summaries = await listSharedSkills();
  return summaries.find((item) => item.id === skill.id) ?? { ...skill, exists: true, assignedInstanceIds: [], assignmentCount: 0 };
}

export async function updateSharedSkill(skillId: string, input: z.infer<typeof updateSharedSkillSchema>) {
  const skill = await getStoredSharedSkillById(skillId);

  if (!skill) {
    return null;
  }

  await assertUniqueSkillName(input.name, skill.id);

  const nextDirectory = toSafeSkillDirectoryName(input.name);
  await assertUniqueSkillDirectoryName(nextDirectory, skill.id);
  const previousDirectoryPath = toSkillDirectoryPath(skill.directoryName);
  const nextDirectoryPath = toSkillDirectoryPath(nextDirectory);

  if (skill.directoryName !== nextDirectory) {
    await fs.rename(previousDirectoryPath, nextDirectoryPath);
  }

  const updated: SharedSkill = {
    ...skill,
    slug: slugifySkillName(input.name),
    name: input.name,
    directoryName: nextDirectory,
    description: input.description ?? null,
    updatedAt: new Date().toISOString(),
  };

  await saveSharedSkill(updated);
  await syncAssignedInstancesForSkill(skill.id);

  const summaries = await listSharedSkills();
  return summaries.find((item) => item.id === updated.id) ?? null;
}

export async function replaceSharedSkillArchive(skillId: string, archive: Express.Multer.File) {
  const skill = await getStoredSharedSkillById(skillId);

  if (!skill) {
    return null;
  }

  if (!archive || !ensureArchiveExtension(archive.originalname)) {
    throw new Error("Shared skills must be uploaded as a .skill or .zip file.");
  }

  await createSkillDirectoryFromArchive(skill.directoryName, archive.buffer);

  const updated: SharedSkill = {
    ...skill,
    updatedAt: new Date().toISOString(),
  };

  await saveSharedSkill(updated);
  await syncAssignedInstancesForSkill(skill.id);

  const summaries = await listSharedSkills();
  return summaries.find((item) => item.id === updated.id) ?? null;
}

export async function deleteSharedSkill(skillId: string) {
  const skill = await getStoredSharedSkillById(skillId);

  if (!skill) {
    return null;
  }

  const assignedInstanceIds = (await getAssignmentsBySkillId()).get(skillId) ?? [];
  const instances = await listStoredInstances();
  const instanceById = new Map(instances.map((instance) => [instance.id, instance]));

  await fs.rm(toSkillDirectoryPath(skill.directoryName), { recursive: true, force: true });
  await deleteStoredSharedSkill(skillId);

  for (const instanceId of assignedInstanceIds) {
    const instance = instanceById.get(instanceId);
    if (instance) {
      await syncInstanceSkillLinks(instance);
    }
  }

  return skill;
}

export async function listInstanceSharedSkills(instanceId: string) {
  const instance = await getStoredInstanceById(instanceId);

  if (!instance) {
    return null;
  }

  return getAssignedSkills(instanceId);
}

export async function assignSharedSkill(instanceId: string, skillId: string) {
  const [instance, skill] = await Promise.all([
    getStoredInstanceById(instanceId),
    getStoredSharedSkillById(skillId),
  ]);

  if (!instance || !skill) {
    return null;
  }

  await saveInstanceSkillAssignment({
    instanceId,
    skillId,
    assignedAt: new Date().toISOString(),
  });
  await syncInstanceSkillLinks(instance);

  return getAssignedSkills(instanceId);
}

export async function unassignSharedSkill(instanceId: string, skillId: string) {
  const instance = await getStoredInstanceById(instanceId);

  if (!instance) {
    return null;
  }

  await deleteInstanceSkillAssignment(instanceId, skillId);
  await syncInstanceSkillLinks(instance);
  return getAssignedSkills(instanceId);
}

export async function syncInstanceSkillLinks(instance: OpenClawInstance) {
  const [stateVolume, sharedSkillMount, assignedSkills] = await Promise.all([
    Promise.resolve(getStateVolume(instance)),
    Promise.resolve(getSharedSkillMount(instance)),
    getAssignedSkills(instance.id),
  ]);

  if (!stateVolume) {
    throw new Error(`Instance "${instance.name}" is missing its managed state volume.`);
  }

  if (!sharedSkillMount && assignedSkills.length === 0) {
    return;
  }

  if (!sharedSkillMount) {
    throw new Error(
      `Instance "${instance.name}" is missing the shared skills mount. Recreate this instance to enable shared skills.`,
    );
  }

  const skillsDir = `${getOpenClawHomeForMountTarget(stateVolume.target)}/workspace/skills`;
  const assignedSkillDirectories = assignedSkills.map((skill) => ({
    skill,
    directoryName: legacySharedSkillDirectoryNameSchema.parse(skill.directoryName),
  }));
  const sharedTargets = assignedSkillDirectories.map(({ directoryName }) => `${env.SHARED_SKILLS_MOUNT_PATH}/${directoryName}`);
  const missingTargets: string[] = [];

  for (const { skill, directoryName } of assignedSkillDirectories) {
    try {
      await fs.access(toSkillDirectoryPath(directoryName));
    } catch {
      missingTargets.push(skill.name);
    }
  }

  if (missingTargets.length) {
    throw new Error(`Assigned shared skills are missing on disk: ${missingTargets.join(", ")}`);
  }

  const scriptLines = [
    "set -eu",
    `state_root=${shellQuote(stateVolume.target)}`,
    `skills_dir=${shellQuote(skillsDir)}`,
    `shared_root=${shellQuote(env.SHARED_SKILLS_MOUNT_PATH)}`,
    `mkdir -p "$skills_dir"`,
    `find "$skills_dir" -mindepth 1 -maxdepth 1 -type l | while read -r entry; do`,
    `  target="$(readlink "$entry" || true)"`,
    `  case "$target" in`,
    `    "$shared_root"/*) rm -f "$entry" ;;`,
    `  esac`,
    `done`,
    ...assignedSkillDirectories.flatMap(({ directoryName }, index) => [
      `target_${index}=${shellQuote(sharedTargets[index])}`,
      `link_${index}=${shellQuote(`${skillsDir}/${directoryName}`)}`,
      `[ -d "$target_${index}" ] || { echo "Missing shared skill directory: $target_${index}" >&2; exit 1; }`,
      `ln -sfn "$target_${index}" "$link_${index}"`,
    ]),
    `chown -R node:node "$state_root"`,
    `chmod -R u+rwX,g+rwX "$state_root"`,
  ];

  const result = await runHelperContainer(
    instance.image,
    [
      `${stateVolume.source}:${stateVolume.target}`,
      `${env.SHARED_SKILLS_VOLUME}:${env.SHARED_SKILLS_MOUNT_PATH}:ro`,
    ],
    ["/bin/sh", "-lc", scriptLines.join("\n")],
  );

  if (result.exitCode && result.exitCode !== 0) {
    throw new Error(result.output || `Failed to sync shared skills for ${instance.name}.`);
  }
}
