import { createHash, randomBytes } from "node:crypto";
import { v4 as uuid } from "uuid";
import { z } from "zod";

import { env } from "../config/env.js";
import type {
  InstanceAuthProviderId,
  InstanceEnvironment,
  InstanceExternalAccess,
  InstanceLogSnapshot,
  InstanceMount,
  OpenClawInstance,
} from "../types.js";
import {
  createInstanceContainer,
  execInContainerWithTimeout,
  getContainerLogs,
  getManagedNetworkSubnets,
  inspectInstanceStatus,
  prepareInstanceMounts,
  removeContainer,
  removeVolume,
  restartContainer,
  runHelperContainer,
  startContainer,
  stopContainer,
} from "./docker.service.js";
import {
  assertSelectableDrive,
  assertSelectableDriveTemplate,
  DEFAULT_DRIVE_TEMPLATE_KEY,
  OPENCLAW_HOME_MOUNT_PATH,
} from "./drive.service.js";
import { refreshTraefikRoutes } from "./route.service.js";
import { syncInstanceSkillLinks } from "./shared-skill.service.js";
import {
  cleanupExpiredOauthSessions,
  deleteStoredInstance,
  deleteStoredOauthSession,
  getStoredInstanceById,
  getStoredOauthSessionByState,
  listStoredInstances,
  saveInstance,
  saveInstances,
  saveOauthSession,
} from "../utils/database.js";

const DEFAULT_EXTERNAL_TARGET_PORT = 18789;
const DASHBOARD_ACCESS_ID = "dashboard";
const DASHBOARD_SUB_PATH = "openclaw";
const GATEWAY_BIND_LOOPBACK = "loopback";
const GATEWAY_BIND_LAN = "lan";
const GATEWAY_MODE_LOCAL = "local";
const CONFIG_HELPER_IMAGE = "busybox:1.36";
const OPENCLAW_AGENT_DIRECTORY = `${OPENCLAW_HOME_MOUNT_PATH}/agents/main/agent`;
const OPENCLAW_AUTH_PROFILES_PATH = `${OPENCLAW_AGENT_DIRECTORY}/auth-profiles.json`;
const OPENCLAW_MODELS_PATH = `${OPENCLAW_AGENT_DIRECTORY}/models.json`;
const OPENAI_CODEX_PROVIDER: InstanceAuthProviderId = "openai-codex";
const OPENAI_CODEX_SCOPE = "openid profile email offline_access";
const OPENAI_CODEX_AUTH_SESSION_MAX_AGE_MS = 1000 * 60 * 30;
const OPENAI_CODEX_MODEL_IDS = ["gpt-5.4", "gpt-5.4-mini", "gpt-5.2"] as const;
const INSTANCE_AUTH_PROVIDER_IDS = [OPENAI_CODEX_PROVIDER] as const;

type OpenAiCodexModelId = (typeof OPENAI_CODEX_MODEL_IDS)[number];

type StartInstanceCodexOauthResult = {
  provider: InstanceAuthProviderId;
  authorizeUrl: string;
  redirectUri: string;
  state: string;
};

type CompleteInstanceCodexOauthResult = {
  provider: InstanceAuthProviderId;
  state: string;
  profileKey: string;
  email: string;
  model: OpenAiCodexModelId;
};

type PreparedInstanceAuthConfig = {
  provider: InstanceAuthProviderId;
  profileKey: string;
  email: string;
  model: OpenAiCodexModelId;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

type InstanceAuthProviderDefinition = {
  id: InstanceAuthProviderId;
  redirectUri: string;
  authSessionMaxAgeMs: number;
  normalizeModel(model: string | undefined): OpenAiCodexModelId;
  buildAuthorizeUrl(input: {
    redirectUri: string;
    state: string;
    codeVerifier: string;
  }): string;
};

const externalAccessNameSchema = z.string().trim().min(2).max(80);
const externalAccessSubPathSchema = z.string().trim().min(1).max(80);
const externalAccessSchema = z.object({
  enabled: z.boolean().default(false),
  allowedOrigins: z.array(z.string().trim()).optional(),
  targetPort: z.coerce.number().int().positive().default(DEFAULT_EXTERNAL_TARGET_PORT),
});

export const createInstanceSchema = z.object({
  name: z.string().min(2),
  image: z.string().trim().optional(),
  driveKey: z.string().trim().min(1).optional(),
  templateKey: z.string().trim().min(1).default(DEFAULT_DRIVE_TEMPLATE_KEY),
  externalAccess: externalAccessSchema.optional(),
  authSessionState: z.string().trim().min(1).optional(),
});

export const startInstanceCodexOauthSchema = z.object({
  provider: z.enum(INSTANCE_AUTH_PROVIDER_IDS).default(OPENAI_CODEX_PROVIDER),
  model: z.enum(OPENAI_CODEX_MODEL_IDS).default("gpt-5.4"),
});

export const completeInstanceCodexOauthSchema = z.object({
  provider: z.enum(INSTANCE_AUTH_PROVIDER_IDS).default(OPENAI_CODEX_PROVIDER),
  state: z.string().trim().min(1),
  pastedValue: z.string().trim().min(1),
});

export const consumeInstanceOauthSessionSchema = z.object({
  provider: z.enum(INSTANCE_AUTH_PROVIDER_IDS).default(OPENAI_CODEX_PROVIDER),
  state: z.string().trim().min(1),
});

export const updateInstanceExternalAccessSchema = externalAccessSchema;

export const createCustomExternalAccessSchema = z.object({
  name: externalAccessNameSchema,
  subPath: externalAccessSubPathSchema,
  enabled: z.boolean().default(true),
  allowedOrigins: z.array(z.string().trim()).optional(),
  targetPort: z.coerce.number().int().positive(),
});

export const updateCustomExternalAccessSchema = z.object({
  name: externalAccessNameSchema,
  subPath: externalAccessSubPathSchema,
  enabled: z.boolean(),
  allowedOrigins: z.array(z.string().trim()).optional(),
  targetPort: z.coerce.number().int().positive(),
});

function slugifyName(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

async function buildManagedRuntime(name: string, id: string, options?: { driveKey?: string }) {
  const slug = slugifyName(name);
  const instanceKey = `${slug}-${id.slice(0, 8)}`;
  const selectedDrive = options?.driveKey ? await assertSelectableDrive(options.driveKey) : null;
  const driveVolumeName = selectedDrive?.volumeName ?? `clawject-${instanceKey}-state`;

  return {
    containerName: `openclaw-${instanceKey}`,
    mounts: [
      { source: driveVolumeName, target: OPENCLAW_HOME_MOUNT_PATH },
      { source: env.SHARED_SKILLS_VOLUME, target: env.SHARED_SKILLS_MOUNT_PATH, readOnly: true },
    ] satisfies InstanceMount[],
    environment: [
      { key: "OPENCLAW_INSTANCE_NAME", value: name },
      { key: "OPENCLAW_INSTANCE_ID", value: id },
    ] satisfies InstanceEnvironment[],
  };
}

function getInstanceHomeMount(instance: OpenClawInstance) {
  return instance.mounts.find((mount) => mount.target === OPENCLAW_HOME_MOUNT_PATH);
}

async function assertNoRunningDriveConflict(instance: Pick<OpenClawInstance, "id" | "name" | "mounts">) {
  const stateMount = instance.mounts.find((mount) => mount.target === OPENCLAW_HOME_MOUNT_PATH);

  if (!stateMount) {
    return;
  }

  const instances = await listStoredInstances();

  for (const candidate of instances) {
    if (candidate.id === instance.id) {
      continue;
    }

    const candidateStateMount = getInstanceHomeMount(candidate);

    if (!candidateStateMount || candidateStateMount.source !== stateMount.source) {
      continue;
    }

    const candidateStatus = await inspectInstanceStatus(candidate);

    if (candidateStatus.status === "running") {
      throw new Error(
        `Drive "${stateMount.source}" is already in use by running instance "${candidate.name}". Stop that container before starting ${instance.name}.`,
      );
    }
  }
}

function getOpenClawHomeForMountTarget(mountTarget: string) {
  return mountTarget;
}

function getOpenClawConfigPath(mountTarget: string) {
  return `${getOpenClawHomeForMountTarget(mountTarget)}/openclaw.json`;
}

function getOpenClawAgentPath(mountTarget: string, fileName: "auth-profiles.json" | "models.json") {
  return `${getOpenClawHomeForMountTarget(mountTarget)}/agents/main/agent/${fileName}`;
}

function shellEscape(value: string) {
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
}

function logInstanceEvent(instance: Pick<OpenClawInstance, "id" | "name">, event: string, details?: Record<string, unknown>) {
  console.log(
    `[instance:${instance.id}] ${instance.name} ${event}${details ? ` ${JSON.stringify(details)}` : ""}`,
  );
}

function isOpenAiCodexModelId(value: string): value is OpenAiCodexModelId {
  return OPENAI_CODEX_MODEL_IDS.includes(value as OpenAiCodexModelId);
}

function normalizeOpenAiCodexModelId(model: string | undefined): OpenAiCodexModelId {
  if (model && isOpenAiCodexModelId(model)) {
    return model;
  }

  return "gpt-5.4";
}

function encodeBase64Url(value: Buffer) {
  return value.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, "base64").toString("utf8");
}

function generateOauthState() {
  return randomBytes(16).toString("hex");
}

function generatePkceVerifier() {
  return encodeBase64Url(randomBytes(48));
}

function createPkceChallenge(codeVerifier: string) {
  return encodeBase64Url(createHash("sha256").update(codeVerifier).digest());
}

function buildOpenAiCodexAuthorizeUrl(redirectUri: string, state: string, codeVerifier: string) {
  const url = new URL(env.OPENAI_CODEX_AUTH_BASE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.OPENAI_CODEX_CLIENT_ID);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", OPENAI_CODEX_SCOPE);
  url.searchParams.set("code_challenge", createPkceChallenge(codeVerifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("id_token_add_organizations", "true");
  url.searchParams.set("codex_cli_simplified_flow", "true");
  url.searchParams.set("originator", "openclaw");
  return url.toString();
}

const INSTANCE_AUTH_PROVIDERS: Record<InstanceAuthProviderId, InstanceAuthProviderDefinition> = {
  "openai-codex": {
    id: OPENAI_CODEX_PROVIDER,
    redirectUri: "http://localhost:1455/auth/callback",
    authSessionMaxAgeMs: OPENAI_CODEX_AUTH_SESSION_MAX_AGE_MS,
    normalizeModel: normalizeOpenAiCodexModelId,
    buildAuthorizeUrl: ({ redirectUri, state, codeVerifier }) => buildOpenAiCodexAuthorizeUrl(redirectUri, state, codeVerifier),
  },
};

function buildOpenAiCodexProfileKey(email: string) {
  return `${OPENAI_CODEX_PROVIDER}:${email.toLowerCase()}`;
}

function buildManagedModelsConfig() {
  return {
    providers: {
      codex: {
        baseUrl: "https://chatgpt.com/backend-api",
        auth: "token",
        api: "openai-codex-responses",
        models: [
          {
            id: "gpt-5.4",
            name: "gpt-5.4",
            api: "openai-codex-responses",
            reasoning: true,
            input: ["text", "image"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 272000,
            maxTokens: 128000,
            compat: {
              supportsReasoningEffort: true,
              supportsUsageInStreaming: true,
            },
          },
          {
            id: "gpt-5.4-mini",
            name: "GPT-5.4-Mini",
            api: "openai-codex-responses",
            reasoning: true,
            input: ["text", "image"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 272000,
            maxTokens: 128000,
            compat: {
              supportsReasoningEffort: true,
              supportsUsageInStreaming: true,
            },
          },
          {
            id: "gpt-5.2",
            name: "gpt-5.2",
            api: "openai-codex-responses",
            reasoning: true,
            input: ["text", "image"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 272000,
            maxTokens: 128000,
            compat: {
              supportsReasoningEffort: true,
              supportsUsageInStreaming: true,
            },
          },
        ],
      },
      "openai-codex": {
        baseUrl: "https://chatgpt.com/backend-api",
        api: "openai-codex-responses",
        models: [],
      },
    },
  };
}

async function parseJsonObjectResponse(response: Response, label: string) {
  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";

  if (!text.trim()) {
    return {};
  }

  if (!contentType.toLowerCase().includes("application/json")) {
    throw new Error(
      `${label} returned ${contentType || "non-JSON content"} with status ${response.status}: ${text.slice(0, 200)}`,
    );
  }

  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(
      `${label} returned invalid JSON with status ${response.status}: ${text.slice(0, 200)}`,
    );
  }
}

function parseManualOauthInput(input: { pastedValue: string; state: string }) {
  const trimmed = input.pastedValue.trim();

  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");

    if (!code || !state) {
      throw new Error("The pasted redirect URL is missing the OAuth code or state.");
    }

    return { code, state };
  }

  return {
    code: trimmed,
    state: input.state,
  };
}

function assertAuthorizedSession(session: Awaited<ReturnType<typeof getStoredOauthSessionByState>>): asserts session is NonNullable<typeof session> & {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  email: string;
} {
  if (!session?.accessToken || !session.refreshToken || !session.email || !session.expiresAt) {
    throw new Error("This auth session has not completed OAuth yet. Finish the paste-in step before creating the instance.");
  }
}

function toPreparedAuthConfig(session: NonNullable<Awaited<ReturnType<typeof getStoredOauthSessionByState>>>): PreparedInstanceAuthConfig {
  assertAuthorizedSession(session);

  return {
    provider: session.provider,
    profileKey: buildOpenAiCodexProfileKey(session.email),
    email: session.email,
    model: normalizeOpenAiCodexModelId(session.model),
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    expiresAt: session.expiresAt,
  };
}

function normalizeAllowedOrigins(allowedOrigins: string[] | undefined) {
  const uniqueOrigins = Array.from(
    new Set(
      (allowedOrigins ?? [])
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  );

  for (const origin of uniqueOrigins) {
    try {
      const url = new URL(origin);
      if (!["http:", "https:"].includes(url.protocol)) {
        throw new Error();
      }
    } catch {
      throw new Error(`Allowed origin ${origin} is not a valid http(s) origin.`);
    }
  }

  return uniqueOrigins;
}

function normalizeCustomSubPath(subPath: string) {
  const normalized = subPath.trim().toLowerCase().replace(/^\/+|\/+$/g, "");

  if (!normalized) {
    throw new Error("Custom external path is required.");
  }

  if (normalized === DASHBOARD_SUB_PATH) {
    throw new Error(`Custom external path cannot use ${DASHBOARD_SUB_PATH} because it is reserved for the dashboard.`);
  }

  if (!/^[a-z0-9_-]+$/.test(normalized)) {
    throw new Error("Custom external path can only include lowercase letters, numbers, dashes, and underscores.");
  }

  return normalized;
}

function buildExternalAccessBasePath(instanceId: string, subPath: string) {
  return `/${instanceId}/${subPath}`;
}

function generateDashboardAuthToken() {
  return randomBytes(24).toString("hex");
}

function buildGatewayControlUiConfig(
  instance: OpenClawInstance,
  dashboardAccess: InstanceExternalAccess,
  existingControlUi: Record<string, unknown> | undefined,
) {
  if (!dashboardAccess.enabled) {
    return undefined;
  }

  return {
    ...(existingControlUi ?? {}),
    basePath: buildExternalAccessBasePath(instance.id, dashboardAccess.subPath),
    allowInsecureAuth: true,
    dangerouslyDisableDeviceAuth: true,
    allowedOrigins: dashboardAccess.allowedOrigins ?? [],
  };
}

function applyPreparedAuthToOpenClawConfig(
  config: Record<string, unknown>,
  authConfig: PreparedInstanceAuthConfig | undefined,
) {
  if (!authConfig || authConfig.provider !== OPENAI_CODEX_PROVIDER) {
    return config;
  }

  return {
    ...config,
    agents: {
      ...(config.agents && typeof config.agents === "object" ? config.agents as Record<string, unknown> : {}),
      defaults: {
        ...(config.agents && typeof config.agents === "object"
          && (config.agents as Record<string, unknown>).defaults
          && typeof (config.agents as Record<string, unknown>).defaults === "object"
          ? (config.agents as Record<string, unknown>).defaults as Record<string, unknown>
          : {}),
        models: {
          [`${OPENAI_CODEX_PROVIDER}/${authConfig.model}`]: {},
        },
        model: {
          primary: `${OPENAI_CODEX_PROVIDER}/${authConfig.model}`,
        },
      },
    },
    auth: {
      ...(config.auth && typeof config.auth === "object" ? config.auth as Record<string, unknown> : {}),
      profiles: {
        ...(
          config.auth && typeof config.auth === "object"
            && (config.auth as Record<string, unknown>).profiles
            && typeof (config.auth as Record<string, unknown>).profiles === "object"
            ? (config.auth as Record<string, unknown>).profiles as Record<string, unknown>
            : {}
        ),
        [authConfig.profileKey]: {
          provider: OPENAI_CODEX_PROVIDER,
          mode: "oauth",
          email: authConfig.email,
        },
      },
    },
    wizard: {
      ...(config.wizard && typeof config.wizard === "object" ? config.wizard as Record<string, unknown> : {}),
      lastRunAt: new Date().toISOString(),
      lastRunCommand: "configure",
      lastRunMode: GATEWAY_MODE_LOCAL,
    },
    meta: {
      ...(config.meta && typeof config.meta === "object" ? config.meta as Record<string, unknown> : {}),
      lastTouchedAt: new Date().toISOString(),
    },
    plugins: {
      ...(config.plugins && typeof config.plugins === "object" ? config.plugins as Record<string, unknown> : {}),
      entries: {
        ...(
          config.plugins && typeof config.plugins === "object"
            && (config.plugins as Record<string, unknown>).entries
            && typeof (config.plugins as Record<string, unknown>).entries === "object"
            ? (config.plugins as Record<string, unknown>).entries as Record<string, unknown>
            : {}
        ),
        openai: {
          enabled: true,
        },
      },
    },
  };
}

async function buildOpenClawConfig(instance: OpenClawInstance, authConfig?: PreparedInstanceAuthConfig) {
  const dashboardAccess = getDashboardAccess(instance);
  const trustedProxies = dashboardAccess.enabled ? await getManagedNetworkSubnets() : [];
  const dashboardAuthToken = instance.dashboardAuthToken ?? await readInstanceDashboardAuthToken(instance) ?? generateDashboardAuthToken();
  const existingConfig = await readInstanceOpenClawConfig(instance);
  const existingGateway = existingConfig?.gateway && typeof existingConfig.gateway === "object"
    ? existingConfig.gateway as Record<string, unknown>
    : undefined;
  const existingControlUi = existingGateway?.controlUi && typeof existingGateway.controlUi === "object"
    ? existingGateway.controlUi as Record<string, unknown>
    : undefined;

  const gateway: Record<string, unknown> = {
    ...(existingGateway ?? {}),
    mode: GATEWAY_MODE_LOCAL,
    port: dashboardAccess.targetPort,
    bind: dashboardAccess.enabled ? GATEWAY_BIND_LAN : GATEWAY_BIND_LOOPBACK,
    auth: {
      ...(existingGateway?.auth && typeof existingGateway.auth === "object" ? existingGateway.auth as Record<string, unknown> : {}),
      mode: "token",
      token: dashboardAuthToken,
    },
  };

  const controlUi = buildGatewayControlUiConfig(instance, dashboardAccess, existingControlUi);
  if (controlUi) {
    gateway.controlUi = controlUi;
  } else {
    delete gateway.controlUi;
  }

  if (trustedProxies.length > 0) {
    gateway.trustedProxies = trustedProxies;
  } else {
    delete gateway.trustedProxies;
  }

  delete gateway.remote;

  instance.dashboardAuthToken = dashboardAuthToken;

  const config = {
    ...(existingConfig ?? {}),
    gateway,
  };

  return applyPreparedAuthToOpenClawConfig(config, authConfig);
}

async function writeInstanceOpenClawConfig(instance: OpenClawInstance, config: Record<string, unknown>) {
  const stateMount = getInstanceHomeMount(instance);

  if (!stateMount) {
    throw new Error(`Unable to locate the OpenClaw state volume for ${instance.name}.`);
  }

  const openClawHome = getOpenClawHomeForMountTarget(stateMount.target);
  const configPath = getOpenClawConfigPath(stateMount.target);
  const tempConfigPath = `${configPath}.tmp`;
  const configJson = `${JSON.stringify(config, null, 2)}\n`;
  logInstanceEvent(instance, "config-write-start", {
    volume: stateMount.source,
    mountTarget: stateMount.target,
    configPath,
    bytes: Buffer.byteLength(configJson, "utf8"),
  });
  const script = [
    `mkdir -p ${shellEscape(openClawHome)}`,
    `printf '%s' ${shellEscape(configJson)} > ${shellEscape(tempConfigPath)}`,
    `chmod 600 ${shellEscape(tempConfigPath)}`,
    `mv ${shellEscape(tempConfigPath)} ${shellEscape(configPath)}`,
  ].join("\n");

  const result = await runHelperContainer(
    CONFIG_HELPER_IMAGE,
    [`${stateMount.source}:${stateMount.target}`],
    ["/bin/sh", "-lc", `${script}\nchown 1000:1000 ${shellEscape(configPath)}`],
  );

  if (result.exitCode !== 0) {
    console.error(
      `[instance:${instance.id}] ${instance.name} config-write-failed ${JSON.stringify({
        volume: stateMount.source,
        mountTarget: stateMount.target,
        configPath,
        exitCode: result.exitCode,
        output: result.output,
      })}`,
    );
    throw new Error(
      `Failed to write OpenClaw config for ${instance.name}.${result.output ? ` ${result.output}` : ""}`,
    );
  }

  logInstanceEvent(instance, "config-write-complete", {
    volume: stateMount.source,
    configPath,
    exitCode: result.exitCode,
  });
}

async function readInstanceJsonFile(instance: OpenClawInstance, filePath: string) {
  const stateMount = getInstanceHomeMount(instance);

  if (!stateMount) {
    return null;
  }

  const result = await runHelperContainer(
    CONFIG_HELPER_IMAGE,
    [`${stateMount.source}:${stateMount.target}`],
    ["/bin/sh", "-lc", `cat ${shellEscape(filePath)}`],
  );

  if (result.exitCode !== 0 || !result.output.trim()) {
    return null;
  }

  try {
    return JSON.parse(result.output.trim()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function writeInstanceJsonFile(instance: OpenClawInstance, filePath: string, value: Record<string, unknown>) {
  const stateMount = getInstanceHomeMount(instance);

  if (!stateMount) {
    throw new Error(`Unable to locate the OpenClaw state volume for ${instance.name}.`);
  }

  const parentDirectory = filePath.slice(0, filePath.lastIndexOf("/"));
  const tempPath = `${filePath}.tmp`;
  const json = `${JSON.stringify(value, null, 2)}\n`;
  const script = [
    `mkdir -p ${shellEscape(parentDirectory)}`,
    `printf '%s' ${shellEscape(json)} > ${shellEscape(tempPath)}`,
    `chmod 600 ${shellEscape(tempPath)}`,
    `mv ${shellEscape(tempPath)} ${shellEscape(filePath)}`,
    `chown 1000:1000 ${shellEscape(filePath)}`,
  ].join("\n");

  const result = await runHelperContainer(
    CONFIG_HELPER_IMAGE,
    [`${stateMount.source}:${stateMount.target}`],
    ["/bin/sh", "-lc", script],
  );

  if (result.exitCode !== 0) {
    throw new Error(
      `Failed to write ${filePath} for ${instance.name}.${result.output ? ` ${result.output}` : ""}`,
    );
  }
}

function defaultDashboardAccess(): InstanceExternalAccess {
  return {
    id: DASHBOARD_ACCESS_ID,
    kind: "dashboard",
    name: "Dashboard",
    subPath: DASHBOARD_SUB_PATH,
    enabled: false,
    allowedOrigins: [],
    targetPort: DEFAULT_EXTERNAL_TARGET_PORT,
  };
}

function defaultExternalAccesses() {
  return [defaultDashboardAccess()];
}

function ensureDashboardAccess(externalAccess: InstanceExternalAccess[] | undefined) {
  const accesses = externalAccess?.length ? [...externalAccess] : [];
  const dashboard = accesses.find((access) => access.id === DASHBOARD_ACCESS_ID || access.kind === "dashboard");
  const customs = accesses.filter((access) => access.id !== DASHBOARD_ACCESS_ID && access.kind !== "dashboard");

  return [
    {
      ...defaultDashboardAccess(),
      ...dashboard,
      id: DASHBOARD_ACCESS_ID,
      kind: "dashboard" as const,
      name: "Dashboard",
      subPath: DASHBOARD_SUB_PATH,
      allowedOrigins: normalizeAllowedOrigins(dashboard?.allowedOrigins),
    },
    ...customs.map((access) => ({
      ...access,
      kind: "custom" as const,
      subPath: normalizeCustomSubPath(access.subPath),
      allowedOrigins: normalizeAllowedOrigins(access.allowedOrigins),
    })),
  ];
}

function validateUniqueCustomSubPaths(accesses: InstanceExternalAccess[]) {
  const seen = new Set<string>();

  for (const access of accesses.filter((item) => item.kind === "custom")) {
    if (seen.has(access.subPath)) {
      throw new Error(`Custom external path ${access.subPath} is already in use for this instance.`);
    }
    seen.add(access.subPath);
  }
}

function getDashboardAccess(instance: Pick<OpenClawInstance, "externalAccess">) {
  return ensureDashboardAccess(instance.externalAccess).find((access) => access.kind === "dashboard") ?? defaultDashboardAccess();
}

function resolveDashboardAccess(
  current: InstanceExternalAccess[],
  input: z.infer<typeof externalAccessSchema> | undefined,
) {
  const accesses = ensureDashboardAccess(current);
  const dashboard = accesses.find((access) => access.kind === "dashboard") ?? defaultDashboardAccess();
  const next = {
    ...dashboard,
    ...(input ?? {}),
  };

  const updatedDashboard: InstanceExternalAccess = {
    ...dashboard,
    enabled: next.enabled,
    allowedOrigins: next.enabled ? normalizeAllowedOrigins(next.allowedOrigins) : [],
    targetPort: next.targetPort || DEFAULT_EXTERNAL_TARGET_PORT,
  };

  return [updatedDashboard, ...accesses.filter((access) => access.kind === "custom")];
}

function createCustomExternalAccessRecord(
  input: z.infer<typeof createCustomExternalAccessSchema>,
): InstanceExternalAccess {
  return {
    id: uuid(),
    kind: "custom",
    name: input.name.trim(),
    subPath: normalizeCustomSubPath(input.subPath),
    enabled: input.enabled,
    allowedOrigins: input.enabled ? normalizeAllowedOrigins(input.allowedOrigins) : [],
    targetPort: input.targetPort,
  };
}

function updateCustomExternalAccessRecord(
  current: InstanceExternalAccess,
  input: z.infer<typeof updateCustomExternalAccessSchema>,
): InstanceExternalAccess {
  return {
    ...current,
    name: input.name.trim(),
    subPath: normalizeCustomSubPath(input.subPath),
    enabled: input.enabled,
    allowedOrigins: input.enabled ? normalizeAllowedOrigins(input.allowedOrigins) : [],
    targetPort: input.targetPort,
  };
}

async function syncInstanceExternalAccess(instance: OpenClawInstance) {
  const stateMount = getInstanceHomeMount(instance);

  if (!stateMount) {
    throw new Error(`Unable to locate the OpenClaw state volume for ${instance.name}.`);
  }

  const config = await buildOpenClawConfig(instance);
  await writeInstanceOpenClawConfig(instance, config);
  await refreshTraefikRoutes();
}

async function readInstanceOpenClawConfig(instance: OpenClawInstance) {
  const stateMount = getInstanceHomeMount(instance);

  if (!stateMount) {
    return null;
  }

  const result = await runHelperContainer(
    CONFIG_HELPER_IMAGE,
    [`${stateMount.source}:${stateMount.target}`],
    ["/bin/sh", "-lc", `cat ${shellEscape(getOpenClawConfigPath(stateMount.target))}`],
  );

  if (result.exitCode !== 0) {
    console.warn(
      `[instance:${instance.id}] ${instance.name} config-read-miss ${JSON.stringify({
        volume: stateMount.source,
        mountTarget: stateMount.target,
        configPath: getOpenClawConfigPath(stateMount.target),
        exitCode: result.exitCode,
        output: result.output,
      })}`,
    );
    return null;
  }

  try {
    return JSON.parse(result.output.trim()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function readInstanceDashboardAuthToken(instance: OpenClawInstance) {
  const parsed = await readInstanceOpenClawConfig(instance);
  const gateway = parsed?.gateway && typeof parsed.gateway === "object"
    ? parsed.gateway as Record<string, unknown>
    : undefined;
  const auth = gateway?.auth && typeof gateway.auth === "object"
    ? gateway.auth as Record<string, unknown>
    : undefined;
  const token = auth?.token;
  return typeof token === "string" && token.trim() ? token : null;
}

async function exchangeOpenAiCodexCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: env.OPENAI_CODEX_CLIENT_ID,
    code: params.code,
    code_verifier: params.codeVerifier,
    redirect_uri: params.redirectUri,
  });

  const response = await fetch(env.OPENAI_CODEX_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body,
  });

  const payload = await parseJsonObjectResponse(response, "OpenAI token endpoint");

  if (!response.ok) {
    const description = typeof payload.error_description === "string"
      ? payload.error_description
      : typeof payload.error === "string"
        ? payload.error
        : "OAuth token exchange failed.";
    throw new Error(description);
  }

  const accessToken = typeof payload.access_token === "string" ? payload.access_token : null;
  const refreshToken = typeof payload.refresh_token === "string" ? payload.refresh_token : null;
  const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : Number(payload.expires_in ?? 0);

  if (!accessToken || !refreshToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error("OAuth token exchange did not return the expected access, refresh, and expiry values.");
  }

  return {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

function getEmailFromAccessToken(accessToken: string) {
  const segments = accessToken.split(".");

  if (segments.length < 2) {
    return null;
  }

  try {
    const payload = JSON.parse(decodeBase64Url(segments[1])) as Record<string, unknown>;
    const profile = payload["https://api.openai.com/profile"];

    if (profile && typeof profile === "object") {
      const email = (profile as Record<string, unknown>).email;
      if (typeof email === "string" && email.trim()) {
        return email.trim().toLowerCase();
      }
    }

    if (typeof payload.email === "string" && payload.email.trim()) {
      return payload.email.trim().toLowerCase();
    }
  } catch {
    return null;
  }

  return null;
}

async function getOpenAiCodexProfile(accessToken: string) {
  const tokenEmail = getEmailFromAccessToken(accessToken);

  if (tokenEmail) {
    return { email: tokenEmail };
  }

  const response = await fetch(env.OPENAI_CODEX_USERINFO_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  const payload = await parseJsonObjectResponse(response, "OpenAI userinfo endpoint");

  if (!response.ok) {
    const description = typeof payload.error_description === "string"
      ? payload.error_description
      : typeof payload.error === "string"
        ? payload.error
        : "Unable to read the OpenAI user profile for this OAuth session.";
    throw new Error(description);
  }

  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";

  if (!email) {
    throw new Error("OpenAI OAuth completed, but the profile response did not include an email address.");
  }

  return { email };
}

async function writePreparedInstanceAuthFiles(instance: OpenClawInstance, authConfig: PreparedInstanceAuthConfig) {
  const stateMount = getInstanceHomeMount(instance);

  if (!stateMount) {
    throw new Error(`Unable to locate the OpenClaw state volume for ${instance.name}.`);
  }

  const existingAuthProfiles = await readInstanceJsonFile(instance, getOpenClawAgentPath(stateMount.target, "auth-profiles.json"));
  const existingModels = await readInstanceJsonFile(instance, getOpenClawAgentPath(stateMount.target, "models.json"));

  const nextAuthProfiles = {
    version: 1,
    ...(
      existingAuthProfiles && typeof existingAuthProfiles === "object"
        ? existingAuthProfiles
        : {}
    ),
    profiles: {
      ...(
        existingAuthProfiles?.profiles && typeof existingAuthProfiles.profiles === "object"
          ? existingAuthProfiles.profiles as Record<string, unknown>
          : {}
      ),
      [authConfig.profileKey]: {
        type: "oauth",
        provider: OPENAI_CODEX_PROVIDER,
        access: authConfig.accessToken,
        refresh: authConfig.refreshToken,
        expires: authConfig.expiresAt,
        email: authConfig.email,
      },
    },
  };

  const nextModels = {
    ...buildManagedModelsConfig(),
    ...(
      existingModels && typeof existingModels === "object"
        ? existingModels
        : {}
    ),
    providers: {
      ...buildManagedModelsConfig().providers,
      ...(
        existingModels?.providers && typeof existingModels.providers === "object"
          ? existingModels.providers as Record<string, unknown>
          : {}
      ),
    },
  };

  await writeInstanceJsonFile(instance, getOpenClawAgentPath(stateMount.target, "auth-profiles.json"), nextAuthProfiles);
  await writeInstanceJsonFile(instance, getOpenClawAgentPath(stateMount.target, "models.json"), nextModels);
}

async function maybeRestartAfterExternalAccessChange(instance: OpenClawInstance) {
  if (!instance.containerId) {
    return;
  }

  const status = await inspectInstanceStatus(instance);
  if (status.status === "running") {
    await restartContainer(instance.containerId);
  }
}

export async function listInstances() {
  const instances = await reconcileInstances();

  return Promise.all(
    instances.map(async (instance) => {
      const containerState = await inspectInstanceStatus(instance);
      let openClawVersion: string | null = null;
      let dashboardAuthToken: string | null = null;

      if (containerState.status === "running" && instance.containerId) {
        try {
          openClawVersion = await detectOpenClawVersion(instance.containerId);
        } catch {
          openClawVersion = null;
        }
      }

      try {
        dashboardAuthToken = await readInstanceDashboardAuthToken(instance) ?? instance.dashboardAuthToken ?? null;
      } catch {
        dashboardAuthToken = instance.dashboardAuthToken ?? null;
      }

      return {
        ...instance,
        externalAccess: ensureDashboardAccess(instance.externalAccess),
        status: containerState.status,
        runtime: containerState.details?.State ?? null,
        openClawVersion,
        dashboardAuthToken,
      };
    }),
  );
}

export async function getInstanceById(instanceId: string) {
  await reconcileInstances();
  return getStoredInstanceById(instanceId);
}

export async function createInstance(input: z.infer<typeof createInstanceSchema>) {
  const now = new Date().toISOString();
  const id = uuid();
  const resolvedImage = input.image || env.DEFAULT_OPENCLAW_IMAGE;
  let preparedAuthConfig: PreparedInstanceAuthConfig | undefined;
  let authSessionToDelete: string | undefined;

  if (!resolvedImage) {
    throw new Error(
      "No deployable OpenClaw image is configured. Set DEFAULT_OPENCLAW_IMAGE in apps/api/.env or enter a real image in the form.",
    );
  }

  if (input.authSessionState) {
    const authSession = await getStoredOauthSessionByState(input.authSessionState);

    if (!authSession) {
      throw new Error("The selected auth session was not found or has expired. Complete the OAuth step again.");
    }

    preparedAuthConfig = toPreparedAuthConfig(authSession);
    authSessionToDelete = authSession.state;
  }

  const runtime = await buildManagedRuntime(input.name, id, { driveKey: input.driveKey });
  const instance: OpenClawInstance = {
    id,
    name: input.name,
    image: resolvedImage,
    containerName: runtime.containerName,
    mounts: runtime.mounts,
    environment: runtime.environment,
    externalAccess: resolveDashboardAccess(defaultExternalAccesses(), input.externalAccess),
    status: "created",
    createdAt: now,
    updatedAt: now,
  };

  logInstanceEvent(instance, "create-begin", {
    image: instance.image,
    containerName: instance.containerName,
    mounts: instance.mounts,
    externalAccess: instance.externalAccess,
  });

  await saveInstance(instance);
  logInstanceEvent(instance, "instance-saved-initial");
  const template = input.driveKey ? null : await assertSelectableDriveTemplate(input.templateKey);

  await prepareInstanceMounts(instance, { templateVolumeName: template?.volumeName });
  const openClawConfig = await buildOpenClawConfig(instance, preparedAuthConfig);
  await writeInstanceOpenClawConfig(instance, openClawConfig);
  if (preparedAuthConfig) {
    await writePreparedInstanceAuthFiles(instance, preparedAuthConfig);
  }
  logInstanceEvent(instance, "config-synced", { dashboardAuthTokenPresent: Boolean(instance.dashboardAuthToken) });
  const container = await createInstanceContainer(instance, { prepareMounts: false });
  instance.containerId = container.id;
  logInstanceEvent(instance, "container-created", { containerId: container.id });
  await saveInstance(instance);
  await assertNoRunningDriveConflict(instance);
  logInstanceEvent(instance, "drive-conflict-check-passed");
  await startContainer(container.id);
  logInstanceEvent(instance, "container-started", { containerId: container.id });
  instance.status = "running";

  await saveInstance(instance);
  logInstanceEvent(instance, "instance-saved-running");
  if (authSessionToDelete) {
    await deleteStoredOauthSession(authSessionToDelete);
  }
  await syncInstanceSkillLinks(instance);
  logInstanceEvent(instance, "create-complete");

  return instance;
}

export async function startInstanceCodexOauth(
  input: z.infer<typeof startInstanceCodexOauthSchema>,
): Promise<StartInstanceCodexOauthResult> {
  const provider = INSTANCE_AUTH_PROVIDERS[input.provider];
  await cleanupExpiredOauthSessions(provider.authSessionMaxAgeMs);
  const state = generateOauthState();
  const codeVerifier = generatePkceVerifier();
  const model = provider.normalizeModel(input.model);
  const redirectUri = provider.redirectUri;
  const authorizeUrl = provider.buildAuthorizeUrl({ redirectUri, state, codeVerifier });

  await saveOauthSession({
    state,
    provider: provider.id,
    model,
    codeVerifier,
    redirectUri,
    accessToken: null,
    refreshToken: null,
    expiresAt: null,
    email: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  return {
    provider: provider.id,
    authorizeUrl,
    redirectUri,
    state,
  };
}

export async function completeInstanceCodexOauth(
  input: z.infer<typeof completeInstanceCodexOauthSchema>,
): Promise<CompleteInstanceCodexOauthResult> {
  const requestedProvider = INSTANCE_AUTH_PROVIDERS[input.provider];
  await cleanupExpiredOauthSessions(requestedProvider.authSessionMaxAgeMs);
  const session = await getStoredOauthSessionByState(input.state);

  if (!session) {
    throw new Error("The OpenAI Codex OAuth session was not found or has expired. Start the setup flow again.");
  }

  if (session.provider !== input.provider) {
    await deleteStoredOauthSession(session.state);
    throw new Error("The OAuth callback provider did not match the stored session.");
  }

  const provider = INSTANCE_AUTH_PROVIDERS[session.provider];
  const model = provider.normalizeModel(session.model);
  const manualInput = parseManualOauthInput(input);
  if (manualInput.state !== session.state) {
    throw new Error("The pasted redirect did not match the current OAuth session state.");
  }
  const tokens = await exchangeOpenAiCodexCode({
    code: manualInput.code,
    codeVerifier: session.codeVerifier,
    redirectUri: session.redirectUri,
  });
  const profile = await getOpenAiCodexProfile(tokens.accessToken);
  const preparedSession = {
    ...session,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
    email: profile.email,
    updatedAt: new Date().toISOString(),
  };
  await saveOauthSession(preparedSession);
  const preparedAuthConfig = toPreparedAuthConfig(preparedSession);

  return {
    provider: provider.id,
    state: preparedSession.state,
    profileKey: preparedAuthConfig.profileKey,
    email: profile.email,
    model,
  };
}

export async function deleteInstance(instanceId: string, removeData = false) {
  await reconcileInstances();
  const instance = await getStoredInstanceById(instanceId);

  if (!instance) {
    return null;
  }

  if (instance.containerId) {
    await removeContainer(instance.containerId);
  }

  if (removeData) {
    const managedVolumes = instance.mounts
      .map((mount) => mount.source)
      .filter((source) => source.startsWith("clawject-") && !source.startsWith("clawject-drive-") && source !== env.SHARED_SKILLS_VOLUME);

    for (const volumeName of managedVolumes) {
      await removeVolume(volumeName);
    }
  }

  await deleteStoredInstance(instanceId);
  await refreshTraefikRoutes();
  return instance;
}

async function updateInstanceStatus(instanceId: string, action: "start" | "stop" | "restart") {
  await reconcileInstances();
  const instance = await getStoredInstanceById(instanceId);

  if (!instance?.containerId) {
    return null;
  }

  if (action === "start") {
    await syncInstanceSkillLinks(instance);
    await assertNoRunningDriveConflict(instance);
    await startContainer(instance.containerId);
    instance.dashboardAuthToken = await readInstanceDashboardAuthToken(instance) ?? instance.dashboardAuthToken ?? null;
    await saveInstance(instance);
  }

  if (action === "stop") {
    await stopContainer(instance.containerId);
  }

  if (action === "restart") {
    await syncInstanceSkillLinks(instance);
    await assertNoRunningDriveConflict(instance);
    await restartContainer(instance.containerId);
    instance.dashboardAuthToken = await readInstanceDashboardAuthToken(instance) ?? instance.dashboardAuthToken ?? null;
    await saveInstance(instance);
  }

  instance.updatedAt = new Date().toISOString();
  await saveInstance(instance);
  return instance;
}

export function startInstance(instanceId: string) {
  return updateInstanceStatus(instanceId, "start");
}

export function stopInstance(instanceId: string) {
  return updateInstanceStatus(instanceId, "stop");
}

export function restartInstance(instanceId: string) {
  return updateInstanceStatus(instanceId, "restart");
}

export async function updateInstanceExternalAccess(instanceId: string, input: z.infer<typeof updateInstanceExternalAccessSchema>) {
  await reconcileInstances();
  const instance = await getStoredInstanceById(instanceId);

  if (!instance) {
    return null;
  }

  instance.externalAccess = resolveDashboardAccess(instance.externalAccess, input);
  instance.updatedAt = new Date().toISOString();

  await saveInstance(instance);
  await syncInstanceExternalAccess(instance);
  await maybeRestartAfterExternalAccessChange(instance);
  instance.dashboardAuthToken = await readInstanceDashboardAuthToken(instance) ?? instance.dashboardAuthToken ?? null;
  await saveInstance(instance);

  return instance;
}

export async function createInstanceCustomExternalAccess(
  instanceId: string,
  input: z.infer<typeof createCustomExternalAccessSchema>,
) {
  await reconcileInstances();
  const instance = await getStoredInstanceById(instanceId);

  if (!instance) {
    return null;
  }

  const nextAccess = createCustomExternalAccessRecord(input);
  const nextExternalAccess = [...ensureDashboardAccess(instance.externalAccess), nextAccess];
  validateUniqueCustomSubPaths(nextExternalAccess);
  instance.externalAccess = nextExternalAccess;
  instance.updatedAt = new Date().toISOString();

  await saveInstance(instance);
  await refreshTraefikRoutes();
  return instance;
}

export async function updateInstanceCustomExternalAccess(
  instanceId: string,
  accessId: string,
  input: z.infer<typeof updateCustomExternalAccessSchema>,
) {
  await reconcileInstances();
  const instance = await getStoredInstanceById(instanceId);

  if (!instance) {
    return null;
  }

  const existingAccess = ensureDashboardAccess(instance.externalAccess).find((access) => access.id === accessId && access.kind === "custom");

  if (!existingAccess) {
    return null;
  }

  const nextExternalAccess = ensureDashboardAccess(instance.externalAccess).map((access) =>
    access.id === accessId ? updateCustomExternalAccessRecord(existingAccess, input) : access,
  );
  validateUniqueCustomSubPaths(nextExternalAccess);
  instance.externalAccess = nextExternalAccess;
  instance.updatedAt = new Date().toISOString();

  await saveInstance(instance);
  await refreshTraefikRoutes();
  return instance;
}

export async function deleteInstanceCustomExternalAccess(instanceId: string, accessId: string) {
  await reconcileInstances();
  const instance = await getStoredInstanceById(instanceId);

  if (!instance) {
    return null;
  }

  const existingAccess = ensureDashboardAccess(instance.externalAccess).find((access) => access.id === accessId && access.kind === "custom");

  if (!existingAccess) {
    return null;
  }

  instance.externalAccess = ensureDashboardAccess(instance.externalAccess).filter((access) => access.id !== accessId);
  instance.updatedAt = new Date().toISOString();

  await saveInstance(instance);
  await refreshTraefikRoutes();
  return instance;
}

export async function getInstanceLogs(instanceId: string, tail = 200): Promise<InstanceLogSnapshot | null> {
  await reconcileInstances();
  const instance = await getStoredInstanceById(instanceId);

  if (!instance?.containerId) {
    return null;
  }

  const logs = await getContainerLogs(instance.containerId, tail);

  return {
    instanceId: instance.id,
    containerName: instance.containerName,
    logs,
  };
}

async function detectOpenClawVersion(containerId: string) {
  const result = await execInContainerWithTimeout(
    containerId,
    [
      "/bin/sh",
      "-lc",
      [
        "if command -v openclaw >/dev/null 2>&1; then",
        "  openclaw --version </dev/null || openclaw version </dev/null",
        "elif command -v sudo >/dev/null 2>&1; then",
        "  sudo -n openclaw --version </dev/null || sudo -n openclaw version </dev/null",
        "else",
        "  exit 127",
        "fi",
      ].join("\n"),
    ],
    3000,
  );

  if (result.exitCode && result.exitCode !== 0) {
    return null;
  }

  return result.stdout.split("\n").find((line) => line.trim())?.trim() ?? null;
}

export async function reconcileInstances() {
  const storedInstances = await listStoredInstances();
  const nextInstances = await Promise.all(
    storedInstances.map(async (instance) => {
      const containerState = await inspectInstanceStatus(instance);
      const nextStatus = containerState.status;

      return {
        ...instance,
        externalAccess: ensureDashboardAccess(instance.externalAccess),
        status: nextStatus,
        updatedAt: nextStatus === instance.status ? instance.updatedAt : new Date().toISOString(),
      };
    }),
  );

  await saveInstances(nextInstances.map((instance) => ({
    ...instance,
    externalAccess: ensureDashboardAccess(instance.externalAccess),
  })));
  await refreshTraefikRoutes();
  return nextInstances.map((instance) => ({
    ...instance,
    externalAccess: ensureDashboardAccess(instance.externalAccess),
  }));
}
