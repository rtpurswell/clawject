import Docker, { NetworkInspectInfo, type ContainerInfo } from "dockerode";
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { PassThrough } from "node:stream";

import { env } from "../config/env.js";
import type { InstanceEnvironment, InstanceMount, OpenClawInstance, ServiceLogSnapshot } from "../types.js";

const docker = new Docker({ socketPath: env.DOCKER_SOCKET_PATH });
const TEMPLATE_HELPER_IMAGE = "busybox:1.36";
const MANAGED_DRIVE_TEMPLATE_ROOT = path.resolve(process.cwd(), "src/templates/managed-drive");
const MANAGED_DRIVE_TEMPLATE_DIRECTORIES = [
  "workspace",
  "workspace/memory",
  "workspace/skills",
] as const;
const MANAGED_DRIVE_TEMPLATE_FILES = [
  "workspace/AGENTS.md",
  "workspace/SOUL.md",
  "workspace/TOOLS.md",
  "workspace/IDENTITY.md",
  "workspace/USER.md",
] as const;

function splitImageReference(image: string) {
  const lastSlashIndex = image.lastIndexOf("/");
  const lastColonIndex = image.lastIndexOf(":");
  const hasTag = lastColonIndex > lastSlashIndex;

  return {
    repository: hasTag ? image.slice(0, lastColonIndex) : image,
    tag: hasTag ? image.slice(lastColonIndex + 1) : "latest",
  };
}

function toDockerBinds(mounts: InstanceMount[]) {
  return mounts.map((mount) =>
    `${mount.source}:${mount.target}${mount.readOnly ? ":ro" : ""}`,
  );
}

function toDockerEnvVars(environment: InstanceEnvironment[]) {
  return environment.map((item) => `${item.key}=${item.value}`);
}

function shellEscape(value: string) {
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
}

export async function ensureNetwork() {
  const networks = await docker.listNetworks();
  const existing = networks.find((network: NetworkInspectInfo) => network.Name === env.MANAGED_NETWORK);

  if (!existing) {
    await docker.createNetwork({ Name: env.MANAGED_NETWORK });
  }
}

export async function getManagedNetworkSubnets() {
  await ensureNetwork();
  const network = await docker.getNetwork(env.MANAGED_NETWORK).inspect();

  return Array.from(
    new Set(
      (network.IPAM?.Config ?? [])
        .map((config) => config.Subnet?.trim())
        .filter((subnet): subnet is string => Boolean(subnet)),
    ),
  );
}

export async function createInstanceContainer(
  instance: OpenClawInstance,
  options?: { prepareMounts?: boolean; templateVolumeName?: string | null },
) {
  await ensureNetwork();
  await ensureImage(instance.image);
  if (options?.prepareMounts !== false) {
    await prepareInstanceMounts(instance, { templateVolumeName: options?.templateVolumeName });
  }

  const container = await docker.createContainer({
    name: instance.containerName,
    Image: instance.image,
    Env: toDockerEnvVars(instance.environment),
    HostConfig: {
      Binds: toDockerBinds(instance.mounts),
      RestartPolicy: { Name: "unless-stopped" },
    },
    NetworkingConfig: {
      EndpointsConfig: {
        [env.MANAGED_NETWORK]: {},
      },
    },
    Labels: {
      "clawject.instance-id": instance.id,
      "clawject.managed": "true",
    },
  });

  return container;
}

export async function prepareInstanceMounts(instance: OpenClawInstance, options?: { templateVolumeName?: string | null }) {
  for (const mount of instance.mounts) {
    if (mount.source === env.SHARED_SKILLS_VOLUME) {
      await ensureVolume(mount.source);
      continue;
    }

    if (mount.source.startsWith("clawject-")) {
      const { created } = await ensureVolume(mount.source);
      if (created) {
        await seedManagedVolumeFromTemplate(mount.source, mount.target, options?.templateVolumeName ?? undefined);
      }
      await ensureManagedVolumePermissions(instance.image, mount.source, mount.target);
    }
  }
}

async function ensureVolume(volumeName: string) {
  try {
    await docker.getVolume(volumeName).inspect();
    return { volume: docker.getVolume(volumeName), created: false };
  } catch {
    await docker.createVolume({ Name: volumeName });
    return { volume: docker.getVolume(volumeName), created: true };
  }
}

export async function createVolume(volumeName: string, labels?: Record<string, string>) {
  try {
    await docker.getVolume(volumeName).inspect();
    return docker.getVolume(volumeName);
  } catch {
    await docker.createVolume({ Name: volumeName, Labels: labels });
    return docker.getVolume(volumeName);
  }
}

async function volumeHasContents(volumeName: string, mountPath: string) {
  const result = await runHelperContainer(
    TEMPLATE_HELPER_IMAGE,
    [`${volumeName}:${mountPath}`],
    ["/bin/sh", "-lc", `find ${shellEscape(mountPath)} -mindepth 1 -print -quit`],
  );

  if (result.exitCode !== 0) {
    throw new Error(`Failed to inspect Docker volume "${volumeName}".${result.output ? ` ${result.output}` : ""}`);
  }

  return Boolean(result.output.trim());
}

async function ensureManagedDriveTemplateVolume() {
  await ensureVolume(env.MANAGED_DRIVE_TEMPLATE_VOLUME);

  const templateMountPath = "/template";
  const templateEntries = await Promise.all(
    MANAGED_DRIVE_TEMPLATE_FILES.map(async (filePath) => ({
      filePath,
      content: await fs.readFile(path.join(MANAGED_DRIVE_TEMPLATE_ROOT, filePath), "utf8"),
    })),
  );

  const script = [
    ...MANAGED_DRIVE_TEMPLATE_DIRECTORIES.map((directory) =>
      `mkdir -p ${shellEscape(`${templateMountPath}/${directory}`)}`,
    ),
    ...templateEntries.map((entry) => [
      `mkdir -p ${shellEscape(path.posix.dirname(`${templateMountPath}/${entry.filePath}`))}`,
      `if [ ! -e ${shellEscape(`${templateMountPath}/${entry.filePath}`)} ]; then`,
      `cat <<'EOF' > ${shellEscape(`${templateMountPath}/${entry.filePath}`)}`,
      entry.content.replace(/\n$/, ""),
      "EOF",
      "fi",
    ].join("\n")),
  ].join("\n\n");

  const result = await runHelperContainer(
    TEMPLATE_HELPER_IMAGE,
    [`${env.MANAGED_DRIVE_TEMPLATE_VOLUME}:${templateMountPath}`],
    [
      "/bin/sh",
      "-lc",
      `${script}\nchown -R 1000:1000 ${shellEscape(templateMountPath)}\nchmod -R u+rwX,g+rwX ${shellEscape(templateMountPath)}`,
    ],
  );

  if (result.exitCode !== 0) {
    throw new Error(
      `Failed to seed managed drive template volume "${env.MANAGED_DRIVE_TEMPLATE_VOLUME}".${result.output ? ` ${result.output}` : ""}`,
    );
  }
}

export async function copyVolumeContents(
  sourceVolumeName: string,
  targetVolumeName: string,
  options?: {
    sourcePath?: string;
    targetPath?: string;
    wipeTarget?: boolean;
    sourceReadOnly?: boolean;
  },
) {
  const sourcePath = options?.sourcePath ?? "/source";
  const targetPath = options?.targetPath ?? "/target";
  const sourceMountSuffix = options?.sourceReadOnly === false ? "" : ":ro";

  const result = await runHelperContainer(
    TEMPLATE_HELPER_IMAGE,
    [`${sourceVolumeName}:${sourcePath}${sourceMountSuffix}`, `${targetVolumeName}:${targetPath}`],
    [
      "/bin/sh",
      "-lc",
      [
        `mkdir -p ${shellEscape(targetPath)}`,
        options?.wipeTarget ? `find ${shellEscape(targetPath)} -mindepth 1 -maxdepth 1 -exec rm -rf {} +` : null,
        `cp -a ${shellEscape(`${sourcePath}/.`)} ${shellEscape(targetPath)}/`,
        `chown -R 1000:1000 ${shellEscape(targetPath)}`,
        `chmod -R u+rwX,g+rwX ${shellEscape(targetPath)}`,
      ].filter(Boolean).join(" && "),
    ],
  );

  if (result.exitCode !== 0) {
    throw new Error(
      `Failed to copy Docker volume contents from "${sourceVolumeName}" to "${targetVolumeName}".${result.output ? ` ${result.output}` : ""}`,
    );
  }
}

export async function seedManagedVolumeFromTemplate(volumeName: string, targetPath: string, templateVolumeName = env.MANAGED_DRIVE_TEMPLATE_VOLUME) {
  if (templateVolumeName === env.MANAGED_DRIVE_TEMPLATE_VOLUME) {
    await ensureManagedDriveTemplateVolume();
  }

  const templateMountPath = "/template";
  const hasTemplateContents = await volumeHasContents(templateVolumeName, templateMountPath);

  if (!hasTemplateContents) {
    return;
  }

  await copyVolumeContents(templateVolumeName, volumeName, {
    sourcePath: templateMountPath,
    targetPath,
  });
}

async function ensureManagedVolumePermissions(image: string, volumeName: string, targetPath: string) {
  await ensureImage(image);

  const helper = await docker.createContainer({
    Image: image,
    User: "0:0",
    Cmd: [
      "/bin/sh",
      "-lc",
      [
        `mkdir -p '${targetPath}'`,
        `chown -R node:node '${targetPath}'`,
        `chmod -R u+rwX,g+rwX '${targetPath}'`,
      ].join(" && "),
    ],
    HostConfig: {
      Binds: [`${volumeName}:${targetPath}`],
      AutoRemove: false,
    },
  });

  try {
    await helper.start();
    await helper.wait();
  } finally {
    try {
      await helper.remove({ force: true });
    } catch {
      // Ignore helper cleanup failures.
    }
  }
}

async function ensureImage(image: string) {
  try {
    await docker.getImage(image).inspect();
    return;
  } catch {
    await new Promise<void>((resolve, reject) => {
      docker.pull(image, (error: Error | null, stream: Readable | undefined) => {
        if (error || !stream) {
          reject(error ?? new Error(`Unable to pull image ${image}`));
          return;
        }

        docker.modem.followProgress(stream, (progressError: unknown) => {
          if (progressError) {
            reject(progressError);
            return;
          }
          resolve();
        });
      });
    });
  }
}

export async function installImage(image: string) {
  await ensureImage(image);
  return docker.getImage(image).inspect();
}

export async function removeImage(image: string) {
  try {
    await docker.getImage(image).remove({ force: false });
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode;

    if (statusCode === 404) {
      return;
    }

    throw error;
  }
}

export async function listInstalledImages(repository?: string) {
  const images = await docker.listImages({ all: true });

  return images.flatMap((image) => {
    const repoTags = image.RepoTags ?? [];

    return repoTags
      .filter((tag) => tag !== "<none>:<none>")
      .filter((tag) => {
        if (!repository) {
          return true;
        }

        return splitImageReference(tag).repository === repository;
      })
      .map((tag) => ({
        image: tag,
        repository: splitImageReference(tag).repository,
        tag: splitImageReference(tag).tag,
        imageId: image.Id,
        createdAt: image.Created ? new Date(image.Created * 1000).toISOString() : null,
        sizeBytes: image.Size ?? 0,
      }));
  });
}

export async function inspectContainer(containerId: string) {
  const container = docker.getContainer(containerId);
  return container.inspect();
}

export async function listContainers() {
  return docker.listContainers({
    all: true,
  });
}

export async function getComposeServiceLogs(
  service: ServiceLogSnapshot["service"],
  tail = 200,
): Promise<ServiceLogSnapshot> {
  const containerInfo = await getComposeServiceContainerInfo(service);

  if (!containerInfo) {
    return {
      service,
      containerName: null,
      logs: "No container found for this service.",
    };
  }

  const container = docker.getContainer(containerInfo.Id);
  const stream = await container.logs({
    stdout: true,
    stderr: true,
    tail,
    timestamps: true,
  });
  const output = Buffer.isBuffer(stream) ? stream.toString("utf8") : "";

  return {
    service,
    containerName: containerInfoName(containerInfo),
    logs: output.trim(),
  };
}

export async function getComposeServiceContainerInfo(service: ServiceLogSnapshot["service"]) {
  const containers = await docker.listContainers({
    all: true,
    filters: {
      label: [`com.docker.compose.service=${service}`],
    },
  });

  return containers[0] ?? null;
}

export async function getContainerLogs(
  containerId: string,
  tail = 200,
): Promise<string> {
  const container = docker.getContainer(containerId);
  const stream = await container.logs({
    stdout: true,
    stderr: true,
    tail,
    timestamps: true,
  });

  return Buffer.isBuffer(stream) ? stream.toString("utf8").trim() : "";
}

export async function startContainer(containerId: string) {
  const container = docker.getContainer(containerId);
  await container.start();
}

export async function stopContainer(containerId: string) {
  const container = docker.getContainer(containerId);
  await container.stop();
}

export async function restartContainer(containerId: string) {
  const container = docker.getContainer(containerId);
  await container.restart();
}

export async function restartComposeService(service: ServiceLogSnapshot["service"]) {
  const containerInfo = await getComposeServiceContainerInfo(service);

  if (!containerInfo) {
    throw new Error(`No container found for compose service "${service}".`);
  }

  await restartContainer(containerInfo.Id);
}

export async function removeContainer(containerId: string) {
  const container = docker.getContainer(containerId);
  try {
    await container.remove({ force: true });
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode;

    if (statusCode === 404) {
      return;
    }

    throw error;
  }
}

export async function inspectInstanceStatus(instance: OpenClawInstance) {
  if (!instance.containerId) {
    return { status: "missing" as const };
  }

  try {
    const details = await inspectContainer(instance.containerId);
    return {
      status: details.State.Running ? ("running" as const) : ("stopped" as const),
      details,
    };
  } catch {
    return { status: "missing" as const };
  }
}

export async function execInContainer(containerId: string, cmd: string[]) {
  const container = docker.getContainer(containerId);
  const exec = await container.exec({
    AttachStdout: true,
    AttachStderr: true,
    Cmd: cmd,
    Tty: false,
  });

  const stream = await exec.start({ hijack: true, stdin: false });
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let stdoutText = "";
  let stderrText = "";

  stdout.setEncoding("utf8");
  stderr.setEncoding("utf8");
  stdout.on("data", (chunk: string) => {
    stdoutText += chunk;
  });
  stderr.on("data", (chunk: string) => {
    stderrText += chunk;
  });

  docker.modem.demuxStream(stream, stdout, stderr);

  await new Promise<void>((resolve, reject) => {
    stream.on("end", resolve);
    stream.on("close", resolve);
    stream.on("error", reject);
  });

  const result = await exec.inspect();

  return {
    stdout: stdoutText.trim(),
    stderr: stderrText.trim(),
    exitCode: result.ExitCode ?? null,
  };
}

export async function execInContainerWithTimeout(containerId: string, cmd: string[], timeoutMs: number) {
  return Promise.race([
    execInContainer(containerId, cmd),
    new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error(`Container exec timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    }),
  ]);
}

export function containerInfoName(container: ContainerInfo) {
  return container.Names?.[0]?.replace(/^\//, "") ?? container.Id.slice(0, 12);
}

export async function listVolumes() {
  const result = await docker.listVolumes();
  return result.Volumes ?? [];
}

export function getVolume(volumeName: string) {
  return docker.getVolume(volumeName);
}

export async function removeVolume(volumeName: string) {
  const volume = docker.getVolume(volumeName);

  try {
    await volume.remove();
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode;

    if (statusCode === 404) {
      return;
    }

    throw error;
  }
}

export async function ensureDefaultManagedDriveTemplateVolume() {
  await ensureManagedDriveTemplateVolume();
}

export async function runContainerCommand(
  image: string,
  cmd: string[],
  options?: {
    binds?: string[];
    entrypoint?: string[];
    env?: string[];
    user?: string;
    workingDir?: string;
  },
) {
  await ensureImage(image);

  const container = await docker.createContainer({
    Image: image,
    Entrypoint: options?.entrypoint,
    User: options?.user,
    WorkingDir: options?.workingDir,
    Env: options?.env,
    Cmd: cmd,
    HostConfig: {
      Binds: options?.binds,
      AutoRemove: false,
    },
  });

  try {
    await container.start();
    const waitResult = await container.wait();
    const logs = await container.logs({
      stdout: true,
      stderr: true,
      timestamps: false,
    });

    return {
      exitCode: waitResult.StatusCode,
      output: Buffer.isBuffer(logs) ? logs.toString("utf8").trim() : "",
    };
  } finally {
    try {
      await container.remove({ force: true });
    } catch {
      // Ignore helper cleanup failures.
    }
  }
}

export async function runHelperContainer(
  image: string,
  binds: string[],
  cmd: string[],
) {
  await ensureImage(image);

  const helper = await docker.createContainer({
    Image: image,
    User: "0:0",
    Cmd: cmd,
    HostConfig: {
      Binds: binds,
      AutoRemove: false,
    },
  });

  try {
    await helper.start();
    await helper.wait();
    const logs = await helper.logs({
      stdout: true,
      stderr: true,
      tail: 200,
    });
    const output = Buffer.isBuffer(logs) ? logs.toString("utf8").trim() : "";
    const details = await helper.inspect();

    return {
      exitCode: details.State?.ExitCode ?? null,
      output,
    };
  } finally {
    try {
      await helper.remove({ force: true });
    } catch {
      // Ignore helper cleanup failures.
    }
  }
}
