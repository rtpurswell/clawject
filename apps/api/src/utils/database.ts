import fs from "node:fs/promises";
import path from "node:path";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";

import { env } from "../config/env.js";
import type {
  AccessPermission,
  AppSettings,
  InstanceExternalAccess,
  InstanceOauthSession,
  InstanceSkillAssignment,
  LocalUser,
  OpenClawInstance,
  Role,
  RoleGrant,
  StoredAppAuthSettings,
  SharedSkill,
  UserRoleAssignment,
} from "../types.js";
import { ensureDir, readJsonFile } from "./fileStore.js";

const databasePath = path.join(env.DATA_DIR, "clawject.sqlite");
const legacyInstanceFile = path.join(env.DATA_DIR, "instances.json");
const legacyRouteFile = path.join(env.DATA_DIR, "routes.json");

let sqlPromise: Promise<SqlJsStatic> | null = null;
let dbPromise: Promise<Database> | null = null;

function defaultAppSettings(): AppSettings {
  return {
    customDomain: null,
    ipFilteringEnabled: false,
    allowedIps: [],
    auth: {
      available: true,
      configured: false,
      provider: "oidc",
      oidcIssuerUrl: null,
      oidcEmailClaim: "email",
      clientId: null,
      clientSecretConfigured: false,
      redirectUrl: null,
      allowedEmailDomains: [],
      cookieDomains: [],
      whitelistDomains: [],
      cookieSecure: true,
    },
    updatedAt: new Date(0).toISOString(),
  };
}

function defaultStoredAppAuthSettings(): StoredAppAuthSettings {
  return {
    configured: false,
    provider: "oidc",
    oidcIssuerUrl: null,
    oidcEmailClaim: "email",
    clientId: null,
    clientSecret: null,
    cookieSecret: null,
    redirectUrl: null,
    allowedEmailDomains: [],
    cookieDomains: [],
    whitelistDomains: [],
    cookieSecure: true,
  };
}

type StoredAppSettingsRecord = {
  customDomain: string | null;
  ipFilteringEnabled: boolean;
  allowedIps: string[];
  auth: StoredAppAuthSettings;
  updatedAt: string;
};

function getSql() {
  if (!sqlPromise) {
    sqlPromise = initSqlJs();
  }

  return sqlPromise;
}

async function openDatabase() {
  const SQL = await getSql();
  await ensureDir(path.dirname(databasePath));

  try {
    const file = await fs.readFile(databasePath);
    return new SQL.Database(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return new SQL.Database();
    }
    throw error;
  }
}

async function getDatabase() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await openDatabase();
      initializeSchema(db);
      await migrateLegacyJsonIfNeeded(db);
      migrateLegacyUserRolesToPermissionAssignments(db);
      migrateLegacyAccessGrantsToRoles(db);
      cleanupObsoleteAccessTables(db);
      await persistDatabase(db);
      await cleanupLegacyJson(db);
      return db;
    })();
  }

  return dbPromise;
}

function initializeSchema(db: Database) {
  db.exec(`
    DROP TABLE IF EXISTS routes;
    DROP TABLE IF EXISTS instance_oauth_sessions;

    CREATE TABLE IF NOT EXISTS instances (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      image TEXT NOT NULL,
      container_name TEXT NOT NULL,
      container_id TEXT,
      mounts_json TEXT NOT NULL,
      environment_json TEXT NOT NULL,
      external_access_json TEXT NOT NULL DEFAULT '{"enabled":false,"basePath":null,"targetPort":18789}',
      status TEXT NOT NULL,
      openclaw_version TEXT,
      dashboard_auth_token TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shared_skills (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      directory_name TEXT NOT NULL UNIQUE,
      description TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS instance_skill_assignments (
      instance_id TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      assigned_at TEXT NOT NULL,
      PRIMARY KEY (instance_id, skill_id)
    );

    CREATE TABLE IF NOT EXISTS instance_oauth_sessions (
      state TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      code_verifier TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      access_token TEXT,
      refresh_token TEXT,
      expires_at INTEGER,
      email TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      custom_domain TEXT,
      ip_filtering_enabled INTEGER NOT NULL DEFAULT 0,
      allowed_ips_json TEXT NOT NULL DEFAULT '[]',
      auth_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT,
      is_owner INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL DEFAULT 'member',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_grants (
      id TEXT PRIMARY KEY,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      permissions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(subject_type, subject_id, resource_type, resource_id)
    );

    CREATE TABLE IF NOT EXISTS permission_sets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS permission_set_grants (
      permission_set_id TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      permissions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (permission_set_id, resource_type, resource_id)
    );

    CREATE TABLE IF NOT EXISTS user_permission_set_assignments (
      user_id TEXT NOT NULL,
      permission_set_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, permission_set_id)
    );
  `);

  ensureColumn(
    db,
    "instances",
    "external_access_json",
    `TEXT NOT NULL DEFAULT '{"enabled":false,"basePath":null,"targetPort":18789}'`,
  );

  ensureColumn(
    db,
    "instances",
    "dashboard_auth_token",
    "TEXT",
  );

  ensureColumn(db, "instance_oauth_sessions", "model", "TEXT NOT NULL DEFAULT 'gpt-5.4'");
  ensureColumn(db, "instance_oauth_sessions", "access_token", "TEXT");
  ensureColumn(db, "instance_oauth_sessions", "refresh_token", "TEXT");
  ensureColumn(db, "instance_oauth_sessions", "expires_at", "INTEGER");
  ensureColumn(db, "instance_oauth_sessions", "email", "TEXT");
  ensureColumn(db, "instance_oauth_sessions", "updated_at", "TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z'");

  ensureColumn(
    db,
    "app_settings",
    "ip_filtering_enabled",
    "INTEGER NOT NULL DEFAULT 0",
  );

  ensureColumn(
    db,
    "app_settings",
    "allowed_ips_json",
    `TEXT NOT NULL DEFAULT '[]'`,
  );

  ensureColumn(
    db,
    "app_settings",
    "auth_json",
    `TEXT NOT NULL DEFAULT '{}'`,
  );

  ensureColumn(
    db,
    "users",
    "display_name",
    "TEXT",
  );

  ensureColumn(
    db,
    "users",
    "is_owner",
    "INTEGER NOT NULL DEFAULT 0",
  );

  ensureColumn(
    db,
    "users",
    "role",
    "TEXT NOT NULL DEFAULT 'member'",
  );

  ensureColumn(
    db,
    "access_grants",
    "permissions_json",
    `TEXT NOT NULL DEFAULT '[]'`,
  );

  db.run(
    `INSERT OR IGNORE INTO app_settings (id, custom_domain, ip_filtering_enabled, allowed_ips_json, auth_json, updated_at)
     VALUES (1, NULL, 0, '[]', '{}', ?)`,
    [defaultAppSettings().updatedAt],
  );
}

function ensureColumn(db: Database, tableName: string, columnName: string, definition: string) {
  const statement = db.prepare(`PRAGMA table_info(${tableName})`);
  const existingColumns = new Set<string>();

  while (statement.step()) {
    const row = statement.getAsObject() as { name?: unknown };
    if (row.name) {
      existingColumns.add(String(row.name));
    }
  }

  statement.free();

  if (!existingColumns.has(columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}

function defaultExternalAccess(): InstanceExternalAccess {
  return {
    id: "dashboard",
    kind: "dashboard",
    name: "Dashboard",
    subPath: "openclaw",
    enabled: false,
    allowedOrigins: [],
    targetPort: 18789,
  };
}

function normalizeExternalAccesses(rawValue: unknown): InstanceExternalAccess[] {
  if (Array.isArray(rawValue)) {
    return rawValue.map((item, index) => ({
      ...defaultExternalAccess(),
      id: index === 0 ? "dashboard" : `custom-${index}`,
      kind: index === 0 ? "dashboard" : "custom",
      name: index === 0 ? "Dashboard" : `Route ${index}`,
      subPath: index === 0 ? "openclaw" : `route-${index}`,
      ...item as Partial<InstanceExternalAccess>,
    }));
  }

  if (rawValue && typeof rawValue === "object") {
    const legacy = {
      ...defaultExternalAccess(),
      ...(rawValue as Partial<InstanceExternalAccess>),
    };

    return [legacy];
  }

  return [defaultExternalAccess()];
}

async function migrateLegacyJsonIfNeeded(db: Database) {
  const hasInstances = countRows(db, "instances") > 0;

  if (!hasInstances) {
    const legacyInstances = await readJsonFile<OpenClawInstance[]>(legacyInstanceFile, []);
    for (const instance of legacyInstances) {
      insertOrReplaceInstance(db, instance);
    }
  }
}

async function cleanupLegacyJson(db: Database) {
  const shouldRemoveLegacyInstances = countRows(db, "instances") >= 0;

  if (shouldRemoveLegacyInstances) {
    await removeIfExists(legacyInstanceFile);
  }

  await removeIfExists(legacyRouteFile);
}

function slugifyRoleName(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function migrateLegacyAccessGrantsToRoles(db: Database) {
  if (countRows(db, "permission_sets") > 0 || countRows(db, "access_grants") === 0) {
    return;
  }

  const subjectsStatement = db.prepare(`
    SELECT subject_type, subject_id, MIN(created_at) AS created_at, MAX(updated_at) AS updated_at
    FROM access_grants
    GROUP BY subject_type, subject_id
    ORDER BY MIN(created_at) ASC
  `);
  const userStatement = db.prepare("SELECT email FROM users WHERE id = ?");
  const grantsStatement = db.prepare(`
    SELECT resource_type, resource_id, permissions_json, created_at, updated_at
    FROM access_grants
    WHERE subject_type = ? AND subject_id = ?
    ORDER BY created_at ASC
  `);
  const createdNames = new Set<string>();

  while (subjectsStatement.step()) {
    const subject = subjectsStatement.getAsObject() as Record<string, unknown>;
    const subjectType = String(subject.subject_type);
    const subjectId = String(subject.subject_id);
    const createdAt = String(subject.created_at);
    const updatedAt = String(subject.updated_at);

    let baseName = "Migrated Permission Set";
    if (subjectType === "user") {
      userStatement.reset();
      userStatement.bind([subjectId]);
      if (userStatement.step()) {
        baseName = `Migrated ${String((userStatement.getAsObject() as Record<string, unknown>).email)}`;
      }
    } else {
      baseName = `Migrated legacy ${subjectType}`;
    }

    let candidate = baseName;
    let suffix = 2;
    while (createdNames.has(candidate.toLowerCase())) {
      candidate = `${baseName} ${suffix}`;
      suffix += 1;
    }
    createdNames.add(candidate.toLowerCase());
    const roleId = `migrated-${slugifyRoleName(candidate) || "role"}-${createdNames.size}`;

    db.run(
      `INSERT OR REPLACE INTO permission_sets (id, name, description, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [roleId, candidate, `Migrated from legacy ${subjectType} grants.`, createdAt, updatedAt],
    );

    grantsStatement.reset();
    grantsStatement.bind([subjectType, subjectId]);
    while (grantsStatement.step()) {
      const grant = grantsStatement.getAsObject() as Record<string, unknown>;
      db.run(
        `INSERT OR REPLACE INTO permission_set_grants (
          permission_set_id, resource_type, resource_id, permissions_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          roleId,
          String(grant.resource_type),
          String(grant.resource_id),
          String(grant.permissions_json),
          String(grant.created_at),
          String(grant.updated_at),
        ],
      );
    }
    if (subjectType === "user") {
      db.run(
        `INSERT OR REPLACE INTO user_permission_set_assignments (user_id, permission_set_id, created_at)
         VALUES (?, ?, ?)`,
        [subjectId, roleId, createdAt],
      );
    }
  }

  subjectsStatement.free();
  userStatement.free();
  grantsStatement.free();
}

function cleanupObsoleteAccessTables(db: Database) {
  db.exec(`
    DROP TABLE IF EXISTS group_memberships;
    DROP TABLE IF EXISTS access_groups;
    DROP TABLE IF EXISTS access_grants;
  `);
}

function migrateLegacyUserRolesToPermissionAssignments(db: Database) {
  const statement = db.prepare("SELECT id, role, is_owner, created_at FROM users");

  while (statement.step()) {
    const row = statement.getAsObject() as Record<string, unknown>;
    const userId = String(row.id);
    const role = String(row.role ?? "member").toLowerCase();
    const isOwner = Boolean(Number(row.is_owner ?? 0)) || role === "owner";
    const createdAt = String(row.created_at ?? new Date().toISOString());

    if (isOwner) {
      db.run("UPDATE users SET is_owner = 1 WHERE id = ?", [userId]);
      continue;
    }

    if (role === "admin" || role === "viewer") {
      db.run(
        `INSERT OR REPLACE INTO user_permission_set_assignments (user_id, permission_set_id, created_at)
         VALUES (?, ?, ?)`,
        [userId, `builtin-${role}`, createdAt],
      );
    }
  }

  statement.free();
}

async function removeIfExists(filePath: string) {
  try {
    await fs.rm(filePath, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

function countRows(
  db: Database,
  tableName: string,
) {
  const statement = db.prepare(`SELECT COUNT(*) AS count FROM ${tableName}`);
  statement.step();
  const row = statement.getAsObject() as { count?: number };
  statement.free();
  return Number(row.count ?? 0);
}

function parsePermissionArray(value: unknown): AccessPermission[] {
  if (!value) {
    return [];
  }

  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? parsed.filter((entry): entry is AccessPermission => typeof entry === "string") : [];
}

async function persistDatabase(db: Database) {
  const data = db.export();
  await fs.writeFile(databasePath, Buffer.from(data));
}

function mapInstanceRow(row: Record<string, unknown>): OpenClawInstance {
  return {
    id: String(row.id),
    name: String(row.name),
    image: String(row.image),
    containerName: String(row.container_name),
    containerId: row.container_id ? String(row.container_id) : undefined,
    mounts: JSON.parse(String(row.mounts_json)),
    environment: JSON.parse(String(row.environment_json)),
    externalAccess: row.external_access_json
      ? normalizeExternalAccesses(JSON.parse(String(row.external_access_json)))
      : [defaultExternalAccess()],
    status: row.status as OpenClawInstance["status"],
    openClawVersion: row.openclaw_version ? String(row.openclaw_version) : null,
    dashboardAuthToken: row.dashboard_auth_token ? String(row.dashboard_auth_token) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapSharedSkillRow(row: Record<string, unknown>): SharedSkill {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    directoryName: String(row.directory_name),
    description: row.description ? String(row.description) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapLocalUserRow(row: Record<string, unknown>): LocalUser {
  return {
    id: String(row.id),
    email: String(row.email),
    displayName: row.display_name == null ? null : String(row.display_name),
    isOwner: Boolean(Number(row.is_owner ?? 0)) || String(row.role ?? "") === "owner",
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapRoleGrantRow(row: Record<string, unknown>): RoleGrant {
  return {
    resourceType: String(row.resource_type) as RoleGrant["resourceType"],
    resourceId: String(row.resource_id),
    permissions: parsePermissionArray(row.permissions_json),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapRoleRow(
  row: Record<string, unknown>,
  grants: RoleGrant[],
): Role {
  return {
    id: String(row.id),
    name: String(row.name),
    description: row.description == null ? null : String(row.description),
    grants,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapUserRoleAssignmentRow(row: Record<string, unknown>): UserRoleAssignment {
  return {
    userId: String(row.user_id),
    roleId: String(row.permission_set_id),
    createdAt: String(row.created_at),
  };
}

function mapInstanceSkillAssignmentRow(row: Record<string, unknown>): InstanceSkillAssignment {
  return {
    instanceId: String(row.instance_id),
    skillId: String(row.skill_id),
    assignedAt: String(row.assigned_at),
  };
}

function mapInstanceOauthSessionRow(row: Record<string, unknown>): InstanceOauthSession {
  return {
    state: String(row.state),
    provider: "openai-codex",
    model: String(row.model) as InstanceOauthSession["model"],
    codeVerifier: String(row.code_verifier),
    redirectUri: String(row.redirect_uri),
    accessToken: row.access_token ? String(row.access_token) : null,
    refreshToken: row.refresh_token ? String(row.refresh_token) : null,
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
    email: row.email ? String(row.email) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function parseStoredAuthSettings(row: Record<string, unknown>) {
  const parsed = row.auth_json ? JSON.parse(String(row.auth_json)) as Partial<StoredAppAuthSettings> : {};
  return {
    ...defaultStoredAppAuthSettings(),
    ...parsed,
  } satisfies StoredAppAuthSettings;
}

function mapStoredAppSettingsRow(row: Record<string, unknown>): StoredAppSettingsRecord {
  return {
    customDomain: row.custom_domain ? String(row.custom_domain) : null,
    ipFilteringEnabled: Boolean(Number(row.ip_filtering_enabled ?? 0)),
    allowedIps: row.allowed_ips_json ? JSON.parse(String(row.allowed_ips_json)) : [],
    auth: parseStoredAuthSettings(row),
    updatedAt: String(row.updated_at),
  };
}

function mapAppSettingsRow(row: Record<string, unknown>): AppSettings {
  const stored = mapStoredAppSettingsRow(row);
  return {
    customDomain: stored.customDomain,
    ipFilteringEnabled: stored.ipFilteringEnabled,
    allowedIps: stored.allowedIps,
    auth: {
      available: true,
      configured: stored.auth.configured,
      provider: stored.auth.provider,
      oidcIssuerUrl: stored.auth.oidcIssuerUrl,
      oidcEmailClaim: stored.auth.oidcEmailClaim,
      clientId: stored.auth.clientId,
      clientSecretConfigured: Boolean(stored.auth.clientSecret),
      redirectUrl: stored.auth.redirectUrl,
      allowedEmailDomains: stored.auth.allowedEmailDomains,
      cookieDomains: stored.auth.cookieDomains,
      whitelistDomains: stored.auth.whitelistDomains,
      cookieSecure: stored.auth.cookieSecure,
    },
    updatedAt: stored.updatedAt,
  };
}

export async function listStoredInstances() {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM instances ORDER BY created_at ASC");
  const instances: OpenClawInstance[] = [];

  while (statement.step()) {
    instances.push(mapInstanceRow(statement.getAsObject() as Record<string, unknown>));
  }

  statement.free();
  return instances;
}

export async function getStoredInstanceById(instanceId: string) {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM instances WHERE id = ?");
  statement.bind([instanceId]);
  const instance = statement.step()
    ? mapInstanceRow(statement.getAsObject() as Record<string, unknown>)
    : null;
  statement.free();
  return instance;
}

export async function saveInstance(instance: OpenClawInstance) {
  const db = await getDatabase();
  insertOrReplaceInstance(db, instance);
  await persistDatabase(db);
}

export async function saveInstances(instances: OpenClawInstance[]) {
  const db = await getDatabase();
  db.run("DELETE FROM instances");
  for (const instance of instances) {
    insertOrReplaceInstance(db, instance);
  }
  await persistDatabase(db);
}

function insertOrReplaceInstance(db: Database, instance: OpenClawInstance) {
  db.run(
    `INSERT OR REPLACE INTO instances (
      id, name, image, container_name, container_id, mounts_json, environment_json,
      external_access_json, status, openclaw_version, dashboard_auth_token, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      instance.id,
      instance.name,
      instance.image,
      instance.containerName,
      instance.containerId ?? null,
      JSON.stringify(instance.mounts),
      JSON.stringify(instance.environment),
      JSON.stringify(instance.externalAccess?.length ? instance.externalAccess : [defaultExternalAccess()]),
      instance.status,
      instance.openClawVersion ?? null,
      instance.dashboardAuthToken ?? null,
      instance.createdAt,
      instance.updatedAt,
    ],
  );
}

export async function deleteStoredInstance(instanceId: string) {
  const db = await getDatabase();
  db.run("DELETE FROM instances WHERE id = ?", [instanceId]);
  await persistDatabase(db);
}

export async function listStoredSharedSkills() {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM shared_skills ORDER BY created_at ASC");
  const skills: SharedSkill[] = [];

  while (statement.step()) {
    skills.push(mapSharedSkillRow(statement.getAsObject() as Record<string, unknown>));
  }

  statement.free();
  return skills;
}

export async function getStoredSharedSkillById(skillId: string) {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM shared_skills WHERE id = ?");
  statement.bind([skillId]);
  const skill = statement.step()
    ? mapSharedSkillRow(statement.getAsObject() as Record<string, unknown>)
    : null;
  statement.free();
  return skill;
}

export async function getStoredSharedSkillBySlug(slug: string) {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM shared_skills WHERE slug = ?");
  statement.bind([slug]);
  const skill = statement.step()
    ? mapSharedSkillRow(statement.getAsObject() as Record<string, unknown>)
    : null;
  statement.free();
  return skill;
}

export async function getStoredSharedSkillByName(name: string) {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM shared_skills WHERE lower(name) = lower(?)");
  statement.bind([name]);
  const skill = statement.step()
    ? mapSharedSkillRow(statement.getAsObject() as Record<string, unknown>)
    : null;
  statement.free();
  return skill;
}

export async function saveSharedSkill(skill: SharedSkill) {
  const db = await getDatabase();
  db.run(
    `INSERT OR REPLACE INTO shared_skills (
      id, slug, name, directory_name, description, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      skill.id,
      skill.slug,
      skill.name,
      skill.directoryName,
      skill.description ?? null,
      skill.createdAt,
      skill.updatedAt,
    ],
  );
  await persistDatabase(db);
}

export async function deleteStoredSharedSkill(skillId: string) {
  const db = await getDatabase();
  db.run("DELETE FROM shared_skills WHERE id = ?", [skillId]);
  db.run("DELETE FROM instance_skill_assignments WHERE skill_id = ?", [skillId]);
  await persistDatabase(db);
}

export async function listStoredUsers() {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM users ORDER BY created_at ASC");
  const users: LocalUser[] = [];

  while (statement.step()) {
    users.push(mapLocalUserRow(statement.getAsObject() as Record<string, unknown>));
  }

  statement.free();
  return users;
}

export async function countStoredUsers() {
  const db = await getDatabase();
  return countRows(db, "users");
}

export async function getStoredUserById(userId: string) {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM users WHERE id = ?");
  statement.bind([userId]);
  const user = statement.step()
    ? mapLocalUserRow(statement.getAsObject() as Record<string, unknown>)
    : null;
  statement.free();
  return user;
}

export async function getStoredUserByEmail(email: string) {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM users WHERE lower(email) = lower(?)");
  statement.bind([email]);
  const user = statement.step()
    ? mapLocalUserRow(statement.getAsObject() as Record<string, unknown>)
    : null;
  statement.free();
  return user;
}

export async function saveUser(user: LocalUser) {
  const db = await getDatabase();
  db.run(
    `INSERT OR REPLACE INTO users (
      id, email, display_name, is_owner, role, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      user.id,
      user.email,
      user.displayName ?? null,
      user.isOwner ? 1 : 0,
      user.isOwner ? "owner" : "member",
      user.createdAt,
      user.updatedAt,
    ],
  );
  await persistDatabase(db);
}

export async function deleteStoredUser(userId: string) {
  const db = await getDatabase();
  db.run("DELETE FROM users WHERE id = ?", [userId]);
  db.run("DELETE FROM user_permission_set_assignments WHERE user_id = ?", [userId]);
  await persistDatabase(db);
}

export async function listStoredRoles() {
  const db = await getDatabase();
  const grantsByRoleId = new Map<string, RoleGrant[]>();
  const grantsStatement = db.prepare(`
    SELECT * FROM permission_set_grants
    ORDER BY created_at ASC
  `);

  while (grantsStatement.step()) {
    const row = grantsStatement.getAsObject() as Record<string, unknown>;
    const roleId = String(row.permission_set_id);
    const grants = grantsByRoleId.get(roleId) ?? [];
    grants.push(mapRoleGrantRow(row));
    grantsByRoleId.set(roleId, grants);
  }
  grantsStatement.free();

  const statement = db.prepare("SELECT * FROM permission_sets ORDER BY created_at ASC");
  const roles: Role[] = [];

  while (statement.step()) {
    const row = statement.getAsObject() as Record<string, unknown>;
    roles.push(mapRoleRow(row, grantsByRoleId.get(String(row.id)) ?? []));
  }

  statement.free();
  return roles;
}

export async function getStoredRoleById(roleId: string) {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM permission_sets WHERE id = ?");
  statement.bind([roleId]);
  const row = statement.step()
    ? statement.getAsObject() as Record<string, unknown>
    : null;
  statement.free();

  if (!row) {
    return null;
  }

  const grantsStatement = db.prepare(`
    SELECT * FROM permission_set_grants
    WHERE permission_set_id = ?
    ORDER BY created_at ASC
  `);
  grantsStatement.bind([roleId]);
  const grants: RoleGrant[] = [];
  while (grantsStatement.step()) {
    grants.push(mapRoleGrantRow(grantsStatement.getAsObject() as Record<string, unknown>));
  }
  grantsStatement.free();

  return mapRoleRow(row, grants);
}

export async function saveRole(role: Role) {
  const db = await getDatabase();
  db.run(
    `INSERT OR REPLACE INTO permission_sets (
      id, name, description, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?)`,
    [
      role.id,
      role.name,
      role.description ?? null,
      role.createdAt,
      role.updatedAt,
    ],
  );
  db.run("DELETE FROM permission_set_grants WHERE permission_set_id = ?", [role.id]);
  for (const grant of role.grants) {
    db.run(
      `INSERT OR REPLACE INTO permission_set_grants (
        permission_set_id, resource_type, resource_id, permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
      [
        role.id,
        grant.resourceType,
        grant.resourceId,
        JSON.stringify(grant.permissions),
        grant.createdAt,
        grant.updatedAt,
      ],
    );
  }
  await persistDatabase(db);
}

export async function deleteStoredRole(roleId: string) {
  const db = await getDatabase();
  db.run("DELETE FROM permission_sets WHERE id = ?", [roleId]);
  db.run("DELETE FROM permission_set_grants WHERE permission_set_id = ?", [roleId]);
  db.run("DELETE FROM user_permission_set_assignments WHERE permission_set_id = ?", [roleId]);
  await persistDatabase(db);
}

export async function listStoredUserRoleAssignments() {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM user_permission_set_assignments ORDER BY created_at ASC");
  const assignments: UserRoleAssignment[] = [];
  while (statement.step()) {
    assignments.push(mapUserRoleAssignmentRow(statement.getAsObject() as Record<string, unknown>));
  }
  statement.free();
  return assignments;
}

export async function listStoredUserRoleAssignmentsForUser(userId: string) {
  const db = await getDatabase();
  const statement = db.prepare(`
    SELECT * FROM user_permission_set_assignments
    WHERE user_id = ?
    ORDER BY created_at ASC
  `);
  statement.bind([userId]);
  const assignments: UserRoleAssignment[] = [];
  while (statement.step()) {
    assignments.push(mapUserRoleAssignmentRow(statement.getAsObject() as Record<string, unknown>));
  }
  statement.free();
  return assignments;
}

export async function saveUserRoleAssignment(assignment: UserRoleAssignment) {
  const db = await getDatabase();
  db.run(
    `INSERT OR REPLACE INTO user_permission_set_assignments (
      user_id, permission_set_id, created_at
    ) VALUES (?, ?, ?)`,
    [
      assignment.userId,
      assignment.roleId,
      assignment.createdAt,
    ],
  );
  await persistDatabase(db);
}

export async function deleteStoredUserRoleAssignment(userId: string, roleId: string) {
  const db = await getDatabase();
  db.run(
    "DELETE FROM user_permission_set_assignments WHERE user_id = ? AND permission_set_id = ?",
    [userId, roleId],
  );
  await persistDatabase(db);
}

export async function listStoredInstanceSkillAssignments() {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM instance_skill_assignments ORDER BY assigned_at ASC");
  const assignments: InstanceSkillAssignment[] = [];

  while (statement.step()) {
    assignments.push(mapInstanceSkillAssignmentRow(statement.getAsObject() as Record<string, unknown>));
  }

  statement.free();
  return assignments;
}

export async function listStoredAssignmentsForInstance(instanceId: string) {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM instance_skill_assignments WHERE instance_id = ? ORDER BY assigned_at ASC");
  statement.bind([instanceId]);
  const assignments: InstanceSkillAssignment[] = [];

  while (statement.step()) {
    assignments.push(mapInstanceSkillAssignmentRow(statement.getAsObject() as Record<string, unknown>));
  }

  statement.free();
  return assignments;
}

export async function saveInstanceSkillAssignment(assignment: InstanceSkillAssignment) {
  const db = await getDatabase();
  db.run(
    `INSERT OR REPLACE INTO instance_skill_assignments (
      instance_id, skill_id, assigned_at
    ) VALUES (?, ?, ?)`,
    [
      assignment.instanceId,
      assignment.skillId,
      assignment.assignedAt,
    ],
  );
  await persistDatabase(db);
}

export async function deleteInstanceSkillAssignment(instanceId: string, skillId: string) {
  const db = await getDatabase();
  db.run(
    "DELETE FROM instance_skill_assignments WHERE instance_id = ? AND skill_id = ?",
    [instanceId, skillId],
  );
  await persistDatabase(db);
}

export async function getStoredOauthSessionByState(state: string) {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM instance_oauth_sessions WHERE state = ?");
  statement.bind([state]);
  const session = statement.step()
    ? mapInstanceOauthSessionRow(statement.getAsObject() as Record<string, unknown>)
    : null;
  statement.free();
  return session;
}

export async function deleteStoredOauthSession(state: string) {
  const db = await getDatabase();
  db.run("DELETE FROM instance_oauth_sessions WHERE state = ?", [state]);
  await persistDatabase(db);
}

export async function saveOauthSession(session: InstanceOauthSession) {
  const db = await getDatabase();
  db.run(
    `INSERT OR REPLACE INTO instance_oauth_sessions (
      state, provider, model, code_verifier, redirect_uri, access_token, refresh_token, expires_at, email, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      session.state,
      session.provider,
      session.model,
      session.codeVerifier,
      session.redirectUri,
      session.accessToken ?? null,
      session.refreshToken ?? null,
      session.expiresAt ?? null,
      session.email ?? null,
      session.createdAt,
      session.updatedAt,
    ],
  );
  await persistDatabase(db);
}

export async function cleanupExpiredOauthSessions(maxAgeMs = 1000 * 60 * 30) {
  const db = await getDatabase();
  const cutoff = Date.now() - maxAgeMs;
  const statement = db.prepare("SELECT * FROM instance_oauth_sessions");
  const staleStates: string[] = [];

  while (statement.step()) {
    const session = mapInstanceOauthSessionRow(statement.getAsObject() as Record<string, unknown>);
    if (Number.isNaN(Date.parse(session.createdAt)) || Date.parse(session.createdAt) < cutoff) {
      staleStates.push(session.state);
    }
  }

  statement.free();

  for (const state of staleStates) {
    db.run("DELETE FROM instance_oauth_sessions WHERE state = ?", [state]);
  }

  if (staleStates.length > 0) {
    await persistDatabase(db);
  }
}

export async function getStoredAppSettings() {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM app_settings WHERE id = 1");
  const settings = statement.step()
    ? mapAppSettingsRow(statement.getAsObject() as Record<string, unknown>)
    : defaultAppSettings();
  statement.free();
  return settings;
}

async function getStoredAppSettingsRecord() {
  const db = await getDatabase();
  const statement = db.prepare("SELECT * FROM app_settings WHERE id = 1");
  const settings = statement.step()
    ? mapStoredAppSettingsRow(statement.getAsObject() as Record<string, unknown>)
    : {
      customDomain: defaultAppSettings().customDomain,
      ipFilteringEnabled: defaultAppSettings().ipFilteringEnabled,
      allowedIps: defaultAppSettings().allowedIps,
      auth: defaultStoredAppAuthSettings(),
      updatedAt: defaultAppSettings().updatedAt,
    };
  statement.free();
  return settings;
}

export async function getStoredAppAuthSettings() {
  const settings = await getStoredAppSettingsRecord();
  return settings.auth;
}

export async function saveAppSettings(settings: AppSettings) {
  const db = await getDatabase();
  const existing = await getStoredAppSettingsRecord();
  db.run(
    `INSERT OR REPLACE INTO app_settings (
      id, custom_domain, ip_filtering_enabled, allowed_ips_json, auth_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)`,
    [
      1,
      settings.customDomain,
      settings.ipFilteringEnabled ? 1 : 0,
      JSON.stringify(settings.allowedIps),
      JSON.stringify(existing.auth),
      settings.updatedAt,
    ],
  );
  await persistDatabase(db);
}

export async function saveStoredAppAuthSettings(auth: StoredAppAuthSettings) {
  const db = await getDatabase();
  const existing = await getStoredAppSettingsRecord();
  db.run(
    `INSERT OR REPLACE INTO app_settings (
      id, custom_domain, ip_filtering_enabled, allowed_ips_json, auth_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)`,
    [
      1,
      existing.customDomain,
      existing.ipFilteringEnabled ? 1 : 0,
      JSON.stringify(existing.allowedIps),
      JSON.stringify(auth),
      new Date().toISOString(),
    ],
  );
  await persistDatabase(db);
}
