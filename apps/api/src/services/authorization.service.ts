import type { IncomingHttpHeaders } from "node:http";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { v4 as uuid } from "uuid";
import { z } from "zod";

import type {
  AccessPermission,
  GlobalPermission,
  InstancePermission,
  LocalUser,
  Role,
  RoleGrant,
  UserRoleAssignment,
} from "../types.js";
import {
  countStoredUsers,
  deleteStoredRole,
  deleteStoredUser,
  deleteStoredUserRoleAssignment,
  getStoredInstanceById,
  getStoredRoleById,
  getStoredUserByEmail,
  getStoredUserById,
  listStoredRoles,
  listStoredUserRoleAssignments,
  listStoredUserRoleAssignmentsForUser,
  listStoredUsers,
  saveRole,
  saveUser,
  saveUserRoleAssignment,
} from "../utils/database.js";
import { hasTrustedAuthMarker, isAuthProtectionEnabled } from "./auth.service.js";

const RESOURCE_ALL = "*";
const AUTH_IDENTITY_EMAIL_HEADERS = [
  "x-auth-request-email",
  "x-forwarded-email",
] as const;
const AUTH_IDENTITY_NAME_HEADERS = [
  "x-auth-request-user",
  "x-forwarded-user",
  "x-forwarded-preferred-username",
  "x-forwarded-name",
  "x-forwarded-given-name",
  "x-forwarded-preferred-name",
  "x-forwarded-full-name",
  "x-forwarded-nickname",
  "x-forwarded-login",
] as const;

export const GLOBAL_PERMISSIONS = [
  "instances.read",
  "instances.create",
  "images.read",
  "images.manage",
  "skills.read",
  "skills.manage",
  "drives.read",
  "drives.manage",
  "settings.read",
  "settings.update",
  "system.logs.read",
] as const satisfies readonly GlobalPermission[];

export const INSTANCE_PERMISSIONS = [
  "instance.read",
  "instance.update",
  "instance.delete",
  "instance.lifecycle",
  "instance.logs.read",
  "instance.skills.read",
  "instance.skills.manage",
  "instance.external-access.update",
  "instance.dashboard.open",
  "instance.shell.open",
] as const satisfies readonly InstancePermission[];
const GLOBAL_PERMISSION_SET = new Set<AccessPermission>(GLOBAL_PERMISSIONS);
const INSTANCE_PERMISSION_SET = new Set<AccessPermission>(INSTANCE_PERMISSIONS);
const BUILTIN_ROLE_ADMIN_ID = "builtin-admin";
const BUILTIN_ROLE_VIEWER_ID = "builtin-viewer";
const BUILTIN_ROLE_IDS = new Set([BUILTIN_ROLE_ADMIN_ID, BUILTIN_ROLE_VIEWER_ID]);

type AuthIdentity = {
  identifier: string;
  identifiers: string[];
  displayName: string | null;
};

type AuthorizationContext = {
  user: LocalUser;
  roles: Role[];
  roleAssignments: UserRoleAssignment[];
  grants: RoleGrant[];
  effectiveGlobalPermissions: GlobalPermission[];
  effectiveInstancePermissions: InstancePermission[];
};

declare global {
  namespace Express {
    interface Request {
      currentUser?: LocalUser;
      authorizationContext?: AuthorizationContext;
    }
  }
}

function normalizeHeaderValue(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0]?.trim() ?? "";
  }

  return value?.trim() ?? "";
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

function normalizeName(value: string | null | undefined) {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function dedupePermissions<T extends AccessPermission>(permissions: T[]) {
  return [...new Set(permissions)];
}

function dedupeStrings(values: string[]) {
  return [...new Set(values.filter(Boolean))];
}

function buildBuiltinRoles(): Role[] {
  const now = new Date(0).toISOString();

  return [
    {
      id: BUILTIN_ROLE_ADMIN_ID,
      name: "admin",
      description: "Built-in full access across all instances and app sections.",
      grants: [
        {
          resourceType: "global",
          resourceId: RESOURCE_ALL,
          permissions: [...GLOBAL_PERMISSIONS],
          createdAt: now,
          updatedAt: now,
        },
        {
          resourceType: "instance",
          resourceId: RESOURCE_ALL,
          permissions: [...INSTANCE_PERMISSIONS],
          createdAt: now,
          updatedAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: BUILTIN_ROLE_VIEWER_ID,
      name: "viewer",
      description: "Built-in read-only access across Clawject, without OpenClaw dashboard access.",
      grants: [
        {
          resourceType: "global",
          resourceId: RESOURCE_ALL,
          permissions: ["instances.read", "images.read", "skills.read", "drives.read", "settings.read", "system.logs.read"],
          createdAt: now,
          updatedAt: now,
        },
        {
          resourceType: "instance",
          resourceId: RESOURCE_ALL,
          permissions: ["instance.read", "instance.logs.read", "instance.skills.read"],
          createdAt: now,
          updatedAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    },
  ];
}

async function listAllRoles() {
  return [...buildBuiltinRoles(), ...(await listStoredRoles())];
}

async function getRoleById(roleId: string) {
  const builtin = buildBuiltinRoles().find((role) => role.id === roleId);
  if (builtin) {
    return builtin;
  }

  return getStoredRoleById(roleId);
}

function extractIdentity(headers: IncomingHttpHeaders): AuthIdentity | null {
  const emailCandidates = AUTH_IDENTITY_EMAIL_HEADERS
    .map((headerName) => normalizeHeaderValue(headers[headerName]))
    .filter(Boolean);
  const userCandidates = [
    normalizeHeaderValue(headers["x-auth-request-user"]),
    normalizeHeaderValue(headers["x-forwarded-user"]),
    normalizeHeaderValue(headers["x-forwarded-preferred-username"]),
    normalizeHeaderValue(headers["x-forwarded-login"]),
  ].filter(Boolean);
  const identifiers = dedupeStrings([...emailCandidates, ...userCandidates]).map(normalizeEmail);
  const identifier = identifiers[0];

  if (!identifier) {
    return null;
  }

  const displayName = AUTH_IDENTITY_NAME_HEADERS
    .map((headerName) => normalizeHeaderValue(headers[headerName]))
    .find(Boolean);

  return {
    identifier,
    identifiers,
    displayName: normalizeName(displayName),
  };
}

async function createBootstrapOwner(identity: AuthIdentity) {
  const now = new Date().toISOString();
  const owner: LocalUser = {
    id: uuid(),
    email: identity.identifier,
    displayName: identity.displayName,
    isOwner: true,
    createdAt: now,
    updatedAt: now,
  };
  await saveUser(owner);
  return owner;
}

async function syncUserProfile(user: LocalUser, identity: AuthIdentity) {
  if (user.displayName === identity.displayName) {
    return user;
  }

  const nextUser: LocalUser = {
    ...user,
    displayName: identity.displayName,
    updatedAt: new Date().toISOString(),
  };
  await saveUser(nextUser);
  return nextUser;
}

async function resolveAuthorizedUser(identity: AuthIdentity) {
  for (const identifier of identity.identifiers) {
    const existingUser = await getStoredUserByEmail(identifier);
    if (existingUser) {
      return syncUserProfile(existingUser, identity);
    }
  }

  if ((await countStoredUsers()) === 0) {
    return createBootstrapOwner(identity);
  }

  const approvedUsers = await listStoredUsers();
  console.warn(
    `Rejected authenticated user because no approved local user matched any identity: ${identity.identifiers.join(", ")}. `
    + `Approved identities currently loaded: ${approvedUsers.map((user) => `${user.email} (${user.isOwner ? "owner" : "user"})`).join(", ")}`,
  );
  return null;
}

async function buildAuthorizationContext(user: LocalUser): Promise<AuthorizationContext> {
  const roleAssignments = await listStoredUserRoleAssignmentsForUser(user.id);
  const roles = (await Promise.all(
    roleAssignments.map((assignment) => getRoleById(assignment.roleId)),
  )).filter((entry): entry is Role => Boolean(entry));
  const grants = roles.flatMap((role) => role.grants);
  const effectiveGlobalPermissions = user.isOwner
    ? [...GLOBAL_PERMISSIONS]
    : dedupePermissions(
      grants
        .filter((grant) => grant.resourceType === "global" && grant.resourceId === RESOURCE_ALL)
        .flatMap((grant) => grant.permissions)
        .filter((permission): permission is GlobalPermission => GLOBAL_PERMISSION_SET.has(permission)),
    );
  const effectiveInstancePermissions = user.isOwner
    ? [...INSTANCE_PERMISSIONS]
    : dedupePermissions(
      grants
        .filter((grant) => grant.resourceType === "instance")
        .flatMap((grant) => grant.permissions)
        .filter((permission): permission is InstancePermission => INSTANCE_PERMISSION_SET.has(permission)),
    );

  return {
    user,
    roles,
    roleAssignments,
    grants,
    effectiveGlobalPermissions,
    effectiveInstancePermissions,
  };
}

export async function resolveAuthorizationContextFromHeaders(headers: IncomingHttpHeaders) {
  if (!(await isAuthProtectionEnabled())) {
    return null;
  }

  if (!(await hasTrustedAuthMarker(headers))) {
    return null;
  }

  const identity = extractIdentity(headers);
  if (!identity) {
    return null;
  }

  const user = await resolveAuthorizedUser(identity);
  if (!user) {
    return null;
  }

  return buildAuthorizationContext(user);
}

function hasPermission(
  context: AuthorizationContext,
  resourceType: RoleGrant["resourceType"],
  resourceId: string,
  permissions: AccessPermission[],
) {
  if (context.user.isOwner) {
    return true;
  }

  return context.grants.some((grant) =>
    grant.resourceType === resourceType
      && (grant.resourceId === resourceId || grant.resourceId === RESOURCE_ALL)
      && permissions.some((permission) => grant.permissions.includes(permission)),
  );
}

function requireAuthorizationContext(request: Request) {
  const context = request.authorizationContext;
  if (!context) {
    throw new Error("Authorization context was not initialized for this request.");
  }
  return context;
}

function rejectUnauthorized(response: Response, message: string, status = 403) {
  response.status(status).json({ message });
}

export function createCurrentUserMiddleware(options?: { exemptPaths?: string[]; exemptPrefixes?: string[] }): RequestHandler {
  const exemptPaths = new Set(options?.exemptPaths ?? []);
  const exemptPrefixes = options?.exemptPrefixes ?? [];

  return async (request, response, next) => {
    if (exemptPaths.has(request.path) || exemptPrefixes.some((prefix) => request.path.startsWith(prefix))) {
      next();
      return;
    }

    const authEnabled = await isAuthProtectionEnabled();
    if (!authEnabled) {
      next();
      return;
    }

    if (!(await hasTrustedAuthMarker(request.headers))) {
      rejectUnauthorized(response, "Authentication required", 401);
      return;
    }

    const identity = extractIdentity(request.headers);
    if (!identity) {
      rejectUnauthorized(response, "Authenticated identity headers were not present.", 401);
      return;
    }

    const user = await resolveAuthorizedUser(identity);
    if (!user) {
      rejectUnauthorized(response, "You are signed in, but you do not have access to this Clawject instance.");
      return;
    }

    request.currentUser = user;
    request.authorizationContext = await buildAuthorizationContext(user);
    next();
  };
}

export function createOwnerGuard(): RequestHandler {
  return (request, response, next) => {
    const context = requireAuthorizationContext(request);
    if (context.user.isOwner) {
      next();
      return;
    }

    rejectUnauthorized(response, "Only the Clawject owner can manage users and roles.");
  };
}

export function createGlobalPermissionGuard(permissions: GlobalPermission[]): RequestHandler {
  return (request, response, next) => {
    const context = requireAuthorizationContext(request);
    if (hasPermission(context, "global", RESOURCE_ALL, permissions)) {
      next();
      return;
    }

    rejectUnauthorized(response, "You do not have permission to perform this action.");
  };
}

export function createInstancePermissionGuard(
  getInstanceId: (request: Request) => string,
  permissions: InstancePermission[],
): RequestHandler {
  return async (request, response, next) => {
    const instanceId = getInstanceId(request);
    const instance = await getStoredInstanceById(instanceId);

    if (!instance) {
      response.status(404).json({ message: "Instance not found" });
      return;
    }

    const context = requireAuthorizationContext(request);
    if (hasPermission(context, "instance", instanceId, permissions)) {
      next();
      return;
    }

    rejectUnauthorized(response, "You do not have permission to access this instance.");
  };
}

export async function requireInstancePermissionFromHeaders(
  headers: IncomingHttpHeaders,
  instanceId: string,
  permissions: InstancePermission[],
) {
  if (!(await isAuthProtectionEnabled()) || !(await hasTrustedAuthMarker(headers))) {
    return {
      allowed: false,
      status: 401,
      message: "Authentication required",
    } as const;
  }

  const identity = extractIdentity(headers);
  if (!identity) {
    return {
      allowed: false,
      status: 401,
      message: "Authentication required",
    } as const;
  }

  const user = await resolveAuthorizedUser(identity);
  if (!user) {
    return {
      allowed: false,
      status: 403,
      message: "You are signed in, but you do not have access to this Clawject instance.",
    } as const;
  }

  const context = await buildAuthorizationContext(user);

  const instance = await getStoredInstanceById(instanceId);
  if (!instance) {
    return {
      allowed: false,
      status: 404,
      message: "Instance not found",
    } as const;
  }

  if (hasPermission(context, "instance", instanceId, permissions)) {
    return {
      allowed: true,
      context,
    } as const;
  }

  return {
    allowed: false,
    status: 403,
    message: "You do not have permission to access this instance.",
  } as const;
}

export function filterInstancesForAuthorizedUser<T extends { id: string }>(request: Request, instances: T[]) {
  const context = requireAuthorizationContext(request);

  if (context.user.isOwner || hasPermission(context, "global", RESOURCE_ALL, ["instances.read"])) {
    return instances;
  }

  return instances.filter((instance) =>
    hasPermission(context, "instance", instance.id, ["instance.read"]),
  );
}

export function serializeInstanceForAuthorizedUser<
  T extends {
    id: string;
    dashboardAuthToken?: string | null;
    externalAccess?: Array<{ kind: string; enabled: boolean }>;
  },
>(
  request: Request,
  instance: T,
): Omit<T, "dashboardAuthToken"> & { dashboardAuthToken?: string | null; canOpenDashboard: boolean } {
  const context = requireAuthorizationContext(request);
  const canOpenDashboard = hasPermission(context, "instance", instance.id, ["instance.dashboard.open"]);
  const hasEnabledDashboardAccess = instance.externalAccess?.some((access) => access.kind === "dashboard" && access.enabled) ?? false;

  if (canOpenDashboard && hasEnabledDashboardAccess) {
    return {
      ...instance,
      canOpenDashboard,
    };
  }

  const { dashboardAuthToken: _dashboardAuthToken, ...rest } = instance;
  return {
    ...rest,
    canOpenDashboard,
  };
}

export function getCurrentUserSummary(request: Request) {
  const context = requireAuthorizationContext(request);
  return {
    user: context.user,
    roles: context.roles,
    effectiveGlobalPermissions: context.effectiveGlobalPermissions,
  };
}

async function assertExistingResource(resourceType: RoleGrant["resourceType"], resourceId: string) {
  if (resourceType === "global") {
    if (resourceId !== RESOURCE_ALL) {
      throw new Error("Global grants must use the app-wide resource.");
    }
    return;
  }

  const instance = await getStoredInstanceById(resourceId);
  if (!instance) {
    throw new Error("The selected instance does not exist.");
  }
}

const normalizedNameSchema = z.string().trim().min(1).max(120);

export const createUserSchema = z.object({
  email: z.string().trim().min(1, "Enter the approved email or identity value.").transform(normalizeEmail),
  displayName: z.string().trim().max(160).optional().transform((value) => normalizeName(value)),
});

export const updateUserSchema = z.object({
  email: z.string().trim().min(1, "Enter the approved email or identity value.").transform(normalizeEmail).optional(),
  displayName: z.string().trim().max(160).optional().transform((value) => normalizeName(value)),
});

const roleGrantSchema = z.object({
  resourceType: z.enum(["global", "instance"]),
  resourceId: z.string().trim().min(1).optional().default(RESOURCE_ALL),
  permissions: z.array(z.enum([...GLOBAL_PERMISSIONS, ...INSTANCE_PERMISSIONS] as [AccessPermission, ...AccessPermission[]]))
    .min(1)
    .transform((value) => dedupePermissions(value)),
});

export const createRoleSchema = z.object({
  name: normalizedNameSchema,
  description: z.string().trim().max(500).optional().transform((value) => normalizeName(value)),
  grants: z.array(roleGrantSchema).min(1).transform((grants) => grants.map((grant) => ({
    ...grant,
    resourceId: grant.resourceType === "global" ? RESOURCE_ALL : grant.resourceId,
  }))),
});

export const updateRoleSchema = z.object({
  name: normalizedNameSchema.optional(),
  description: z.string().trim().max(500).optional().transform((value) => normalizeName(value)),
  grants: z.array(roleGrantSchema).min(1).optional().transform((grants) => grants?.map((grant) => ({
    ...grant,
    resourceId: grant.resourceType === "global" ? RESOURCE_ALL : grant.resourceId,
  }))),
});

export async function listAccessOverview() {
  const [users, roles, userRoleAssignments] = await Promise.all([
    listStoredUsers(),
    listAllRoles(),
    listStoredUserRoleAssignments(),
  ]);

  return {
    users,
    roles,
    userRoleAssignments,
  };
}

export async function createLocalUser(input: z.infer<typeof createUserSchema>) {
  const existing = await getStoredUserByEmail(input.email);
  if (existing) {
    return existing;
  }

  const now = new Date().toISOString();
  const user: LocalUser = {
    id: uuid(),
    email: input.email,
    displayName: input.displayName ?? null,
    isOwner: false,
    createdAt: now,
    updatedAt: now,
  };
  await saveUser(user);
  return user;
}

export async function updateLocalUser(userId: string, input: z.infer<typeof updateUserSchema>) {
  const user = await getStoredUserById(userId);
  if (!user) {
    return null;
  }

  if (input.email && input.email !== user.email) {
    const existing = await getStoredUserByEmail(input.email);
    if (existing && existing.id !== userId) {
      throw new Error("Another user already uses that approved identity.");
    }
  }

  const nextUser: LocalUser = {
    ...user,
    email: input.email ?? user.email,
    displayName: input.displayName ?? user.displayName,
    updatedAt: new Date().toISOString(),
  };
  await saveUser(nextUser);
  return nextUser;
}

export async function deleteLocalUser(userId: string) {
  const user = await getStoredUserById(userId);
  if (!user) {
    return null;
  }

  if (user.isOwner) {
    throw new Error("Owner accounts cannot be deleted.");
  }

  await deleteStoredUser(userId);
  return user;
}

async function validateRoleGrants(grants: Array<z.infer<typeof roleGrantSchema>>) {
  const validatedGrants: RoleGrant[] = [];
  const now = new Date().toISOString();

  for (const grant of grants) {
    await assertExistingResource(grant.resourceType, grant.resourceId);
    const invalidPermission = grant.permissions.find((permission) =>
      grant.resourceType === "global"
        ? !GLOBAL_PERMISSION_SET.has(permission)
        : !INSTANCE_PERMISSION_SET.has(permission),
    );

    if (invalidPermission) {
      throw new Error(`Permission "${invalidPermission}" cannot be assigned to a ${grant.resourceType} resource.`);
    }

    validatedGrants.push({
      resourceType: grant.resourceType,
      resourceId: grant.resourceId,
      permissions: grant.permissions,
      createdAt: now,
      updatedAt: now,
    });
  }

  return validatedGrants;
}

export async function createRole(input: z.infer<typeof createRoleSchema>) {
  const existing = (await listAllRoles()).find((role) => role.name.toLowerCase() === input.name.toLowerCase());
  if (existing) {
    throw new Error("A role with that name already exists.");
  }

  const now = new Date().toISOString();
  const role: Role = {
    id: uuid(),
    name: input.name,
    description: input.description ?? null,
    grants: await validateRoleGrants(input.grants),
    createdAt: now,
    updatedAt: now,
  };
  await saveRole(role);
  return role;
}

export async function updateRole(roleId: string, input: z.infer<typeof updateRoleSchema>) {
  if (BUILTIN_ROLE_IDS.has(roleId)) {
    throw new Error("Built-in roles cannot be edited.");
  }

  const role = await getStoredRoleById(roleId);
  if (!role) {
    return null;
  }

  if (input.name && input.name.toLowerCase() !== role.name.toLowerCase()) {
    const existing = (await listAllRoles()).find((entry) => entry.name.toLowerCase() === input.name?.toLowerCase());
    if (existing && existing.id !== roleId) {
      throw new Error("A role with that name already exists.");
    }
  }

  const nextRole: Role = {
    ...role,
    name: input.name ?? role.name,
    description: input.description ?? role.description,
    grants: input.grants
      ? await validateRoleGrants(input.grants)
      : role.grants.map((grant) => ({ ...grant, updatedAt: grant.updatedAt })),
    updatedAt: new Date().toISOString(),
  };
  await saveRole(nextRole);
  return nextRole;
}

export async function deleteRole(roleId: string) {
  if (BUILTIN_ROLE_IDS.has(roleId)) {
    throw new Error("Built-in roles cannot be deleted.");
  }

  const role = await getStoredRoleById(roleId);
  if (!role) {
    return null;
  }

  await deleteStoredRole(roleId);
  return role;
}

export async function assignRoleToUser(userId: string, roleId: string) {
  const [user, role] = await Promise.all([
    getStoredUserById(userId),
    getRoleById(roleId),
  ]);

  if (!user || !role) {
    return null;
  }

  await saveUserRoleAssignment({
    userId,
    roleId,
    createdAt: new Date().toISOString(),
  });

  return {
    user,
    role,
  };
}

export async function unassignRoleFromUser(userId: string, roleId: string) {
  const [user, role] = await Promise.all([
    getStoredUserById(userId),
    getRoleById(roleId),
  ]);

  if (!user || !role) {
    return null;
  }

  await deleteStoredUserRoleAssignment(userId, roleId);

  return {
    user,
    role,
  };
}
