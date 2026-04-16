export type InstanceAuthProviderId = "openai-codex";
export type AppAuthProviderId = "oidc";
export type AccessResourceType = "global" | "instance";
export type GlobalPermission =
  | "instances.read"
  | "instances.create"
  | "images.read"
  | "images.manage"
  | "skills.read"
  | "skills.manage"
  | "drives.read"
  | "drives.manage"
  | "settings.read"
  | "settings.update"
  | "system.logs.read";
export type InstancePermission =
  | "instance.read"
  | "instance.update"
  | "instance.delete"
  | "instance.lifecycle"
  | "instance.logs.read"
  | "instance.skills.read"
  | "instance.skills.manage"
  | "instance.external-access.update"
  | "instance.dashboard.open"
  | "instance.shell.open";
export type AccessPermission = GlobalPermission | InstancePermission;

export type InstanceMount = {
  source: string;
  target: string;
  readOnly?: boolean;
};

export type InstanceEnvironment = {
  key: string;
  value: string;
};

export type InstanceExternalAccess = {
  id: string;
  kind: "dashboard" | "custom";
  name: string;
  subPath: string;
  enabled: boolean;
  allowedOrigins?: string[];
  targetPort: number;
};

export type InstanceOauthSession = {
  state: string;
  provider: InstanceAuthProviderId;
  model: "gpt-5.4" | "gpt-5.4-mini" | "gpt-5.2";
  codeVerifier: string;
  redirectUri: string;
  accessToken?: string | null;
  refreshToken?: string | null;
  expiresAt?: number | null;
  email?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type OpenClawInstance = {
  id: string;
  name: string;
  image: string;
  containerName: string;
  containerId?: string;
  mounts: InstanceMount[];
  environment: InstanceEnvironment[];
  externalAccess: InstanceExternalAccess[];
  status: "created" | "running" | "stopped" | "missing" | "error";
  openClawVersion?: string | null;
  dashboardAuthToken?: string | null;
  canOpenDashboard?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type AppSettings = {
  customDomain: string | null;
  ipFilteringEnabled: boolean;
  allowedIps: string[];
  auth: {
    available: boolean;
    configured: boolean;
    provider: AppAuthProviderId;
    oidcIssuerUrl: string | null;
    oidcEmailClaim: string | null;
    clientId: string | null;
    clientSecretConfigured: boolean;
    redirectUrl: string | null;
    allowedEmailDomains: string[];
    cookieDomains: string[];
    whitelistDomains: string[];
    cookieSecure: boolean;
  };
  currentIp?: string | null;
  updatedAt: string;
};

export type StoredAppAuthSettings = {
  configured: boolean;
  provider: AppAuthProviderId;
  oidcIssuerUrl: string | null;
  oidcEmailClaim: string | null;
  clientId: string | null;
  clientSecret: string | null;
  cookieSecret: string | null;
  redirectUrl: string | null;
  allowedEmailDomains: string[];
  cookieDomains: string[];
  whitelistDomains: string[];
  cookieSecure: boolean;
};

export type LocalUser = {
  id: string;
  email: string;
  displayName: string | null;
  isOwner: boolean;
  createdAt: string;
  updatedAt: string;
};

export type RoleGrant = {
  resourceType: AccessResourceType;
  resourceId: string;
  permissions: AccessPermission[];
  createdAt: string;
  updatedAt: string;
};

export type Role = {
  id: string;
  name: string;
  description: string | null;
  grants: RoleGrant[];
  createdAt: string;
  updatedAt: string;
};

export type UserRoleAssignment = {
  userId: string;
  roleId: string;
  createdAt: string;
};

export type SharedSkill = {
  id: string;
  slug: string;
  name: string;
  directoryName: string;
  description?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SharedSkillSummary = SharedSkill & {
  exists: boolean;
  assignedInstanceIds: string[];
  assignmentCount: number;
};

export type InstanceSkillAssignment = {
  instanceId: string;
  skillId: string;
  assignedAt: string;
};

export type ManagedDriveSet = {
  key: string;
  label: string;
  kind: "managed" | "uploaded";
  volumeName?: string;
  mountPath?: string;
  attachedInstanceIds?: string[];
  attachedContainerNames?: string[];
  attachmentCount?: number;
  status: "attached" | "orphaned" | "available";
};

export type DriveTemplate = {
  key: string;
  label: string;
  kind: "template";
  source: "default" | "custom";
  volumeName?: string;
  mountPath?: string;
  status: "available";
};

export type ServiceLogSnapshot = {
  service: "api" | "web" | "traefik" | "oauth2-proxy";
  containerName: string | null;
  logs: string;
};

export type InstanceLogSnapshot = {
  instanceId: string;
  containerName: string | null;
  logs: string;
};

export type AvailableOpenClawImage = {
  image: string;
  tag: string;
  label: string;
  publishedAt: string | null;
  installed: boolean;
};

export type InstalledOpenClawImage = {
  image: string;
  repository: string;
  tag: string;
  imageId: string;
  createdAt: string | null;
  sizeBytes: number;
};

export type OpenClawImageCatalog = {
  repository: string;
  available: AvailableOpenClawImage[];
  installed: InstalledOpenClawImage[];
};
