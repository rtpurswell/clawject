import type {
  AccessOverview,
  AppSettings,
  AppSetupStatus,
  CompleteInstanceCodexOauthResult,
  CurrentUserSummary,
  DriveTemplate,
  InstanceAuthProviderId,
  Instance,
  InstanceLogSnapshot,
  ManagedDriveSet,
  OpenClawImageCatalog,
  ServiceLogSnapshot,
  SharedSkill,
  StartInstanceCodexOauthResult,
} from "../types";

function getDefaultApiBaseUrl() {
  if (typeof window === "undefined") {
    return "http://localhost";
  }

  const { origin, protocol, hostname } = window.location;

  if (import.meta.env.DEV) {
    return `${protocol}//${hostname}:4000`;
  }

  return origin;
}

const configuredBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
export const baseUrl = configuredBaseUrl ? configuredBaseUrl : getDefaultApiBaseUrl();

let authRedirectInProgress = false;
const authRedirectListeners = new Set<() => void>();

function notifyAuthRedirectListeners() {
  authRedirectListeners.forEach((listener) => listener());
}

function setAuthRedirectInProgress(nextValue: boolean) {
  if (authRedirectInProgress === nextValue) {
    return;
  }

  authRedirectInProgress = nextValue;
  notifyAuthRedirectListeners();
}

export function getAuthRedirectInProgress() {
  return authRedirectInProgress;
}

export function subscribeToAuthRedirect(listener: () => void) {
  authRedirectListeners.add(listener);

  return () => {
    authRedirectListeners.delete(listener);
  };
}

function redirectToSignIn() {
  if (typeof window === "undefined") {
    return;
  }

  setAuthRedirectInProgress(true);
  const signInUrl = new URL("/oauth2/sign_in", window.location.origin);
  signInUrl.searchParams.set("rd", window.location.href);
  window.location.assign(signInUrl.toString());
}

function isAuthRedirectResponse(response: Response) {
  return response.redirected && response.url.includes("/oauth2/");
}

async function request<T>(path: string, init?: RequestInit) {
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const response = await fetch(`${baseUrl}${path}`, {
    headers: isFormData ? init?.headers : {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (isAuthRedirectResponse(response)) {
    redirectToSignIn();
    throw new Error("Authentication required");
  }

  if (!response.ok) {
    if (response.status === 401) {
      redirectToSignIn();
      throw new Error("Authentication required");
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = await response.json() as { message?: string; issues?: Array<{ message?: string }> };
      const issueMessage = body.issues?.map((issue) => issue.message).filter(Boolean).join(" ");
      throw new Error(issueMessage || body.message || `Request failed: ${response.status}`);
    }
    throw new Error(`Request failed: ${response.status}`);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get("content-type") ?? "";

  if (!contentType.includes("application/json")) {
    if (contentType.includes("text/html")) {
      redirectToSignIn();
      throw new Error("Authentication required");
    }

    const body = await response.text();
    throw new Error(`Expected JSON from ${path}, received ${contentType || "unknown content type"}: ${body.slice(0, 80)}`);
  }

  return (await response.json()) as T;
}

export const api = {
  getSetupStatus: () => request<AppSetupStatus>("/api/setup/status"),
  configureOauthSetup: (body: {
    provider: "oidc";
    customDomain: string;
    setupToken?: string;
    oidcIssuerUrl: string;
    oidcEmailClaim: string;
    clientId: string;
    clientSecret?: string;
    redirectUrl: string;
    allowedEmailDomains: string[];
    cookieDomains: string[];
    whitelistDomains: string[];
    cookieSecure: boolean;
  }) =>
    request<AppSettings>("/api/setup/oauth", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateAuthSettings: (body: {
    oidcIssuerUrl: string;
    oidcEmailClaim: string;
    clientId: string;
    clientSecret?: string;
    redirectUrl: string;
    allowedEmailDomains: string[];
    cookieDomains: string[];
    whitelistDomains: string[];
    cookieSecure: boolean;
  }) =>
    request<AppSettings>("/api/settings/auth", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  getInstances: () => request("/api/instances"),
  getImages: () => request<OpenClawImageCatalog>("/api/images"),
  installImage: (body: { image: string }) =>
    request<OpenClawImageCatalog>("/api/images/install", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteImage: (body: { image: string }) =>
    request<OpenClawImageCatalog>("/api/images", {
      method: "DELETE",
      body: JSON.stringify(body),
    }),
  createInstance: (body: unknown) =>
    request<Instance>("/api/instances", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  startInstanceCodexOauth: (
    provider: InstanceAuthProviderId,
    body: { model: "gpt-5.4" | "gpt-5.4-mini" | "gpt-5.2" },
  ) =>
    request<StartInstanceCodexOauthResult>(`/api/instances/oauth/${provider}/start`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  completeInstanceCodexOauth: (provider: InstanceAuthProviderId, body: { pastedValue: string; state: string }) =>
    request<CompleteInstanceCodexOauthResult>(`/api/instances/oauth/${provider}/complete`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateInstanceExternalAccess: (id: string, body: unknown) =>
    request<Instance>(`/api/instances/${id}/external-access`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  createInstanceCustomExternalAccess: (id: string, body: unknown) =>
    request<Instance>(`/api/instances/${id}/external-access/custom`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateInstanceCustomExternalAccess: (id: string, accessId: string, body: unknown) =>
    request<Instance>(`/api/instances/${id}/external-access/custom/${accessId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteInstanceCustomExternalAccess: (id: string, accessId: string) =>
    request<Instance>(`/api/instances/${id}/external-access/custom/${accessId}`, {
      method: "DELETE",
    }),
  getInstanceLogs: (id: string, tail = 200) => request<InstanceLogSnapshot>(`/api/instances/${id}/logs?tail=${tail}`),
  getDrives: () => request<ManagedDriveSet[]>("/api/drives"),
  getDriveTemplates: () => request<DriveTemplate[]>("/api/drives/templates"),
  createDriveTemplate: (body: FormData) =>
    request<DriveTemplate>("/api/drives/templates/upload", {
      method: "POST",
      body,
    }),
  createDriveTemplateFromDrive: (body: { name: string; driveKey: string }) =>
    request<DriveTemplate>("/api/drives/templates/from-drive", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getSkills: () => request<SharedSkill[]>("/api/skills"),
  getSettings: () => request<AppSettings>("/api/settings"),
  getAccessMe: () => request<CurrentUserSummary>("/api/access/me"),
  getAccessOverview: () => request<AccessOverview>("/api/access/overview"),
  createAccessUser: (body: { email: string; displayName?: string }) =>
    request("/api/access/users", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateAccessUser: (id: string, body: { email?: string; displayName?: string }) =>
    request(`/api/access/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteAccessUser: (id: string) => request(`/api/access/users/${id}`, { method: "DELETE" }),
  createRole: (body: {
    name: string;
    description?: string;
    grants: Array<{
      resourceType: "global" | "instance";
      resourceId: string;
      permissions: string[];
    }>;
  }) =>
    request("/api/access/roles", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateRole: (id: string, body: {
    name?: string;
    description?: string;
    grants?: Array<{
      resourceType: "global" | "instance";
      resourceId: string;
      permissions: string[];
    }>;
  }) =>
    request(`/api/access/roles/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteRole: (id: string) => request(`/api/access/roles/${id}`, { method: "DELETE" }),
  assignRoleToUser: (userId: string, roleId: string) =>
    request<void>(`/api/access/users/${userId}/roles/${roleId}`, {
      method: "PUT",
    }),
  unassignRoleFromUser: (userId: string, roleId: string) =>
    request<void>(`/api/access/users/${userId}/roles/${roleId}`, {
      method: "DELETE",
    }),
  updateSettings: (body: unknown) =>
    request<AppSettings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  createSkill: (body: FormData) =>
    request<SharedSkill>("/api/skills", {
      method: "POST",
      body,
    }),
  updateSkill: (id: string, body: unknown) =>
    request<SharedSkill>(`/api/skills/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  replaceSkillArchive: (id: string, body: FormData) =>
    request<SharedSkill>(`/api/skills/${id}/archive`, {
      method: "POST",
      body,
    }),
  deleteSkill: (id: string) => request<SharedSkill>(`/api/skills/${id}`, { method: "DELETE" }),
  deleteDrive: (key: string) => request(`/api/drives/${key}`, { method: "DELETE" }),
  deleteDriveTemplate: (key: string) => request(`/api/drives/templates/${key}`, { method: "DELETE" }),
  startInstance: (id: string) => request(`/api/instances/${id}/start`, { method: "POST" }),
  stopInstance: (id: string) => request(`/api/instances/${id}/stop`, { method: "POST" }),
  restartInstance: (id: string) => request(`/api/instances/${id}/restart`, { method: "POST" }),
  getInstanceSkills: (id: string) => request<SharedSkill[]>(`/api/instances/${id}/skills`),
  assignInstanceSkill: (id: string, skillId: string) => request<SharedSkill[]>(`/api/instances/${id}/skills/${skillId}`, { method: "POST" }),
  unassignInstanceSkill: (id: string, skillId: string) => request<SharedSkill[]>(`/api/instances/${id}/skills/${skillId}`, { method: "DELETE" }),
  syncInstanceSkills: (id: string) => request<void>(`/api/instances/${id}/skills/sync`, { method: "POST" }),
  deleteInstance: (id: string, removeData = false) =>
    request(`/api/instances/${id}?removeData=${removeData}`, { method: "DELETE" }),
  getHealth: () => request("/api/system/health"),
  getLogs: (tail = 200) => request<ServiceLogSnapshot[]>(`/api/system/logs?tail=${tail}`),
};
