import AdmZip from "adm-zip";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

import { env } from "../config/env.js";
import type { DriveTemplate, ManagedDriveSet } from "../types.js";
import {
  copyVolumeContents,
  createVolume,
  ensureDefaultManagedDriveTemplateVolume,
  listVolumes,
  removeVolume,
  runHelperContainer,
} from "./docker.service.js";
import { listStoredInstances } from "../utils/database.js";

export const OPENCLAW_HOME_MOUNT_PATH = "/home/node/.openclaw";
export const DEFAULT_DRIVE_TEMPLATE_KEY = "default";

const driveNameSchema = z.string()
  .trim()
  .min(2)
  .max(120)
  .refine((value) => !/[\/\\\0]/.test(value), "Drive names cannot contain slashes.");

export const createUploadedDriveSchema = z.object({
  name: driveNameSchema,
});

export const createDriveTemplateFromDriveSchema = z.object({
  name: driveNameSchema,
  driveKey: z.string().trim().min(1),
});

type DockerVolume = Awaited<ReturnType<typeof listVolumes>>[number];

function slugifyDriveName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function buildUploadedDriveVolumeName(name: string) {
  return `clawject-drive-${slugifyDriveName(name)}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildTemplateVolumeName(name: string) {
  return `clawject-template-${slugifyDriveName(name)}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseManagedVolumeName(volumeName: string) {
  const match = volumeName.match(/^clawject-(.+)-state$/);

  if (!match) {
    return null;
  }

  return {
    key: match[1],
    kind: "managed" as const,
  };
}

function parseUploadedVolume(volume: DockerVolume) {
  const kind = volume.Labels?.["clawject.drive-kind"];

  if (kind !== "uploaded") {
    return null;
  }

  return {
    key: volume.Labels?.["clawject.drive-key"] ?? volume.Name,
    label: volume.Labels?.["clawject.drive-label"] ?? volume.Name,
    kind: "uploaded" as const,
  };
}

function parseTemplateVolume(volume: DockerVolume) {
  const kind = volume.Labels?.["clawject.drive-kind"];

  if (kind !== "template") {
    return null;
  }

  return {
    key: volume.Labels?.["clawject.template-key"] ?? volume.Name,
    label: volume.Labels?.["clawject.template-label"] ?? volume.Name,
  };
}

function ensureArchiveExtension(filename: string) {
  return filename.toLowerCase().endsWith(".zip");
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

async function replaceDriveContentsFromArchive(volumeName: string, archiveBuffer: Buffer) {
  const tempParent = await fs.mkdtemp(path.join(os.tmpdir(), "clawject-drive-"));
  const tempExtractDir = path.join(tempParent, "extract");

  try {
    await fs.mkdir(tempExtractDir, { recursive: true });
    await extractArchiveToDirectory(archiveBuffer, tempExtractDir);

    const result = await runHelperContainer(
      "busybox:1.36",
      [`${volumeName}:/drive`, `${tempExtractDir}:/upload:ro`],
      [
        "/bin/sh",
        "-lc",
        [
          "mkdir -p /drive",
          "find /drive -mindepth 1 -maxdepth 1 -exec rm -rf {} +",
          "cp -a /upload/. /drive/",
          "chown -R 1000:1000 /drive",
          "chmod -R u+rwX,g+rwX /drive",
        ].join(" && "),
      ],
    );

    if (result.exitCode !== 0) {
      throw new Error(`Failed to unpack drive archive.${result.output ? ` ${result.output}` : ""}`);
    }
  } finally {
    await fs.rm(tempParent, { recursive: true, force: true }).catch(() => undefined);
  }
}

function mapDriveFromVolume(volume: DockerVolume): ManagedDriveSet | null {
  const managed = parseManagedVolumeName(volume.Name);
  if (managed) {
    return {
      key: managed.key,
      label: managed.key,
      kind: managed.kind,
      status: "orphaned",
      volumeName: volume.Name,
      mountPath: OPENCLAW_HOME_MOUNT_PATH,
      attachedInstanceIds: [],
      attachedContainerNames: [],
      attachmentCount: 0,
    };
  }

  const uploaded = parseUploadedVolume(volume);
  if (uploaded) {
    return {
      key: uploaded.key,
      label: uploaded.label,
      kind: uploaded.kind,
      status: "available",
      volumeName: volume.Name,
      mountPath: OPENCLAW_HOME_MOUNT_PATH,
      attachedInstanceIds: [],
      attachedContainerNames: [],
      attachmentCount: 0,
    };
  }

  return null;
}

function mapTemplateFromVolume(volume: DockerVolume): DriveTemplate | null {
  const template = parseTemplateVolume(volume);

  if (!template) {
    return null;
  }

  return {
    key: template.key,
    label: template.label,
    kind: "template",
    source: "custom",
    status: "available",
    volumeName: volume.Name,
    mountPath: OPENCLAW_HOME_MOUNT_PATH,
  };
}

export async function listDriveSets() {
  const [volumes, instances] = await Promise.all([
    listVolumes(),
    listStoredInstances(),
  ]);

  const driveMap = new Map<string, ManagedDriveSet>();
  const driveByVolumeName = new Map<string, ManagedDriveSet>();

  for (const volume of volumes) {
    const drive = mapDriveFromVolume(volume);

    if (!drive) {
      continue;
    }

    driveMap.set(drive.key, drive);
    if (drive.volumeName) {
      driveByVolumeName.set(drive.volumeName, drive);
    }
  }

  for (const instance of instances) {
    for (const mount of instance.mounts) {
      const drive = driveByVolumeName.get(mount.source);

      if (!drive) {
        continue;
      }

      if (drive.kind === "managed") {
        drive.label = instance.name;
      }
      drive.status = "attached";
      drive.mountPath = mount.target;
      drive.attachedInstanceIds = [...(drive.attachedInstanceIds ?? []), instance.id];
      drive.attachedContainerNames = [...(drive.attachedContainerNames ?? []), instance.containerName];
      drive.attachmentCount = (drive.attachmentCount ?? 0) + 1;
    }
  }

  return Array.from(driveMap.values()).sort((left, right) => left.label.localeCompare(right.label));
}

export async function listDriveTemplates() {
  const volumes = await listVolumes();
  const templates = volumes
    .map(mapTemplateFromVolume)
    .filter((template): template is DriveTemplate => Boolean(template));

  const defaultTemplate: DriveTemplate = {
    key: DEFAULT_DRIVE_TEMPLATE_KEY,
    label: "Default template",
    kind: "template",
    source: "default",
    status: "available",
    volumeName: env.MANAGED_DRIVE_TEMPLATE_VOLUME,
    mountPath: OPENCLAW_HOME_MOUNT_PATH,
  };

  return [defaultTemplate, ...templates].sort((left, right) => {
    if (left.source === "default" && right.source !== "default") {
      return -1;
    }

    if (left.source !== "default" && right.source === "default") {
      return 1;
    }

    return left.label.localeCompare(right.label);
  });
}

export async function getDriveSetByKey(key: string) {
  const drives = await listDriveSets();
  return drives.find((drive) => drive.key === key) ?? null;
}

export async function getDriveTemplateByKey(key: string) {
  const templates = await listDriveTemplates();
  return templates.find((template) => template.key === key) ?? null;
}

export async function createUploadedDrive(input: z.infer<typeof createUploadedDriveSchema>, archive: Express.Multer.File) {
  const payload = createUploadedDriveSchema.parse(input);

  if (!archive || !ensureArchiveExtension(archive.originalname)) {
    throw new Error("Drive templates must be uploaded as a .zip file.");
  }

  const volumeName = buildTemplateVolumeName(payload.name);
  const key = volumeName.replace(/^clawject-template-/, "");

  await createVolume(volumeName, {
    "clawject.drive-kind": "template",
    "clawject.template-key": key,
    "clawject.template-label": payload.name,
  });

  try {
    await replaceDriveContentsFromArchive(volumeName, archive.buffer);
  } catch (error) {
    await removeVolume(volumeName).catch(() => undefined);
    throw error;
  }

  const template = await getDriveTemplateByKey(key);

  if (!template) {
    throw new Error("Template upload completed but the new template could not be found.");
  }

  return template;
}

export async function createDriveTemplateFromDrive(input: z.infer<typeof createDriveTemplateFromDriveSchema>) {
  const payload = createDriveTemplateFromDriveSchema.parse(input);
  const drive = await assertSelectableDrive(payload.driveKey);
  if (!drive.volumeName) {
    throw new Error("Selected drive is missing its backing Docker volume.");
  }

  const sourceVolumeName = drive.volumeName;
  const volumeName = buildTemplateVolumeName(payload.name);
  const key = volumeName.replace(/^clawject-template-/, "");

  await createVolume(volumeName, {
    "clawject.drive-kind": "template",
    "clawject.template-key": key,
    "clawject.template-label": payload.name,
  });

  try {
    await copyVolumeContents(sourceVolumeName, volumeName, { wipeTarget: true });
  } catch (error) {
    await removeVolume(volumeName).catch(() => undefined);
    throw error;
  }

  const template = await getDriveTemplateByKey(key);

  if (!template) {
    throw new Error("Template conversion completed but the new template could not be found.");
  }

  return template;
}

export async function deleteDriveSet(key: string) {
  const drive = await getDriveSetByKey(key);

  if (!drive) {
    return null;
  }

  if ((drive.attachmentCount ?? 0) > 0) {
    throw new Error(`Drive "${drive.label}" is attached to a container and cannot be deleted.`);
  }

  if (drive.volumeName) {
    await removeVolume(drive.volumeName);
  }

  return drive;
}

export async function deleteDriveTemplate(key: string) {
  if (key === DEFAULT_DRIVE_TEMPLATE_KEY) {
    throw new Error("The default drive template cannot be deleted.");
  }

  const template = await getDriveTemplateByKey(key);

  if (!template) {
    return null;
  }

  if (template.volumeName) {
    await removeVolume(template.volumeName);
  }

  return template;
}

export async function assertSelectableDrive(key: string) {
  const drive = await getDriveSetByKey(key);

  if (!drive) {
    throw new Error("Selected drive was not found.");
  }

  if (!drive.volumeName) {
    throw new Error("Selected drive is missing its backing Docker volume.");
  }

  return drive;
}

export async function assertSelectableDriveTemplate(key: string) {
  const template = await getDriveTemplateByKey(key);

  if (!template) {
    throw new Error("Selected drive template was not found.");
  }

  if (template.source === "default") {
    await ensureDefaultManagedDriveTemplateVolume();
  }

  if (!template.volumeName) {
    throw new Error("Selected drive template is missing its backing Docker volume.");
  }

  return template;
}
