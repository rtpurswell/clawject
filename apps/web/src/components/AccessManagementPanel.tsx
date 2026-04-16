import { FormEvent, useEffect, useMemo, useState } from "react";

import { api } from "../api/client";
import type {
  AccessOverview,
  AccessPermission,
  CurrentUserSummary,
  Instance,
  Role,
  RoleGrant,
} from "../types";

const GLOBAL_PERMISSION_OPTIONS: AccessPermission[] = [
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
];

const INSTANCE_PERMISSION_OPTIONS: AccessPermission[] = [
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
];

type AccessManagementPanelProps = {
  instances: Instance[];
};

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString();
}

function sortByName<T extends { name: string }>(items: T[]) {
  return [...items].sort((left, right) => left.name.localeCompare(right.name));
}

function sortUsers<T extends { email: string }>(items: T[]) {
  return [...items].sort((left, right) => left.email.localeCompare(right.email));
}

function getUserInitials(value: string) {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "U";
}

export function AccessManagementPanel({ instances }: AccessManagementPanelProps) {
  const [currentUser, setCurrentUser] = useState<CurrentUserSummary | null>(null);
  const [overview, setOverview] = useState<AccessOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionPending, setActionPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState("");
  const [userDisplayName, setUserDisplayName] = useState("");
  const [showAddUserForm, setShowAddUserForm] = useState(false);
  const [showRoleEditor, setShowRoleEditor] = useState(false);
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [roleName, setRoleName] = useState("");
  const [roleDescription, setRoleDescription] = useState("");
  const [grantResourceType, setGrantResourceType] = useState<"global" | "instance">("global");
  const [grantResourceId, setGrantResourceId] = useState("*");
  const [selectedPermissions, setSelectedPermissions] = useState<AccessPermission[]>([]);
  const [draftGrants, setDraftGrants] = useState<RoleGrant[]>([]);
  const [assigningUserId, setAssigningUserId] = useState<string | null>(null);
  const [assignmentRoleId, setAssignmentRoleId] = useState("");

  const isOwner = currentUser?.user.isOwner ?? false;
  const permissionOptions = grantResourceType === "global" ? GLOBAL_PERMISSION_OPTIONS : INSTANCE_PERMISSION_OPTIONS;
  const sortedUsers = useMemo(() => sortUsers(overview?.users ?? []), [overview?.users]);
  const sortedRoles = useMemo(() => sortByName(overview?.roles ?? []), [overview?.roles]);
  const orderedRoles = useMemo(
    () => [...sortedRoles].sort((left, right) => {
      const leftBuiltin = left.id.startsWith("builtin-");
      const rightBuiltin = right.id.startsWith("builtin-");

      if (leftBuiltin === rightBuiltin) {
        return left.name.localeCompare(right.name);
      }

      return leftBuiltin ? -1 : 1;
    }),
    [sortedRoles],
  );
  const assignmentsByUserId = useMemo(() => {
    const assignments = new Map<string, string[]>();
    for (const assignment of overview?.userRoleAssignments ?? []) {
      const current = assignments.get(assignment.userId) ?? [];
      current.push(assignment.roleId);
      assignments.set(assignment.userId, current);
    }
    return assignments;
  }, [overview?.userRoleAssignments]);
  const roleMap = useMemo(
    () => new Map((overview?.roles ?? []).map((role) => [role.id, role])),
    [overview?.roles],
  );

  useEffect(() => {
    void refreshAccessData();
  }, []);

  useEffect(() => {
    if (grantResourceType === "global") {
      setGrantResourceId("*");
      return;
    }

    if (!instances.some((instance) => instance.id === grantResourceId)) {
      setGrantResourceId(instances[0]?.id ?? "");
    }
  }, [grantResourceId, grantResourceType, instances]);

  useEffect(() => {
    setSelectedPermissions((existing) => existing.filter((permission) => permissionOptions.includes(permission)));
  }, [grantResourceType]);

  useEffect(() => {
    if (!sortedRoles.some((role) => role.id === assignmentRoleId)) {
      setAssignmentRoleId(sortedRoles[0]?.id ?? "");
    }
  }, [assignmentRoleId, sortedRoles]);

  async function refreshAccessData() {
    try {
      setLoading(true);
      setError(null);
      const me = await api.getAccessMe();
      setCurrentUser(me);

      if (me.user.isOwner) {
        setOverview(await api.getAccessOverview());
      } else {
        setOverview(null);
      }
    } catch (caughtError) {
      setError((caughtError as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function runOwnerAction(actionKey: string, action: () => Promise<void>) {
    try {
      setActionPending(actionKey);
      setError(null);
      await action();
      await refreshAccessData();
    } catch (caughtError) {
      setError((caughtError as Error).message);
    } finally {
      setActionPending(null);
    }
  }

  function togglePermission(permission: AccessPermission) {
    setSelectedPermissions((existing) =>
      existing.includes(permission)
        ? existing.filter((entry) => entry !== permission)
        : [...existing, permission],
    );
  }

  function resetRoleEditor() {
    setEditingRoleId(null);
    setRoleName("");
    setRoleDescription("");
    setGrantResourceType("global");
    setGrantResourceId("*");
    setSelectedPermissions([]);
    setDraftGrants([]);
    setShowRoleEditor(false);
  }

  function startEditingRole(role: Role) {
    setShowRoleEditor(true);
    setEditingRoleId(role.id);
    setRoleName(role.name);
    setRoleDescription(role.description ?? "");
    setDraftGrants(role.grants);
    setGrantResourceType("global");
    setGrantResourceId("*");
    setSelectedPermissions([]);
  }

  function addDraftGrant() {
    if (selectedPermissions.length === 0 || (grantResourceType === "instance" && !grantResourceId)) {
      return;
    }

    const resourceId = grantResourceType === "global" ? "*" : grantResourceId;
    setDraftGrants((existing) => {
      const filtered = existing.filter((grant) => !(grant.resourceType === grantResourceType && grant.resourceId === resourceId));
      return [
        ...filtered,
        {
          resourceType: grantResourceType,
          resourceId,
          permissions: selectedPermissions,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ];
    });
    setSelectedPermissions([]);
  }

  async function handleCreateUser(event: FormEvent) {
    event.preventDefault();
    await runOwnerAction("create-user", async () => {
      await api.createAccessUser({
        email: userEmail.trim(),
        ...(userDisplayName.trim() ? { displayName: userDisplayName.trim() } : {}),
      });
      setUserEmail("");
      setUserDisplayName("");
      setShowAddUserForm(false);
    });
  }

  async function handleSaveRole(event: FormEvent) {
    event.preventDefault();
    if (!roleName.trim() || draftGrants.length === 0) {
      return;
    }

    await runOwnerAction(editingRoleId ? `update-role:${editingRoleId}` : "create-role", async () => {
      const payload = {
        name: roleName.trim(),
        ...(roleDescription.trim() ? { description: roleDescription.trim() } : {}),
        grants: draftGrants.map((grant) => ({
          resourceType: grant.resourceType,
          resourceId: grant.resourceId,
          permissions: grant.permissions,
        })),
      };

      if (editingRoleId) {
        await api.updateRole(editingRoleId, payload);
      } else {
        await api.createRole(payload);
      }
      resetRoleEditor();
    });
  }

  async function handleAssignRole(event: FormEvent) {
    event.preventDefault();
    if (!assigningUserId || !assignmentRoleId) {
      return;
    }

    await runOwnerAction("assign-role", async () => {
      await api.assignRoleToUser(assigningUserId, assignmentRoleId);
      setAssigningUserId(null);
    });
  }

  if (loading) {
    return <p className="empty-state">Loading access controls...</p>;
  }

  return (
    <section className="stack">
      <section className="access-hero">
        <div className="space-y-2">
          <h3>Identity Management</h3>
          <p>
            Configure user permissions, role-based access control, and organization-wide security policies for your
            infrastructure workspace.
          </p>
        </div>
        <div className="access-hero-stats">
          <div className="access-hero-stat">
            <span>Signed In</span>
            <strong>{currentUser?.user.displayName ?? currentUser?.user.email ?? "Unknown user"}</strong>
          </div>
          <div className="access-hero-stat">
            <span>Owner Access</span>
            <strong>{currentUser?.user.isOwner ? "Yes" : "No"}</strong>
          </div>
          <div className="access-hero-stat">
            <span>Assigned Roles</span>
            <strong>{currentUser?.roles.length ?? 0}</strong>
          </div>
        </div>
      </section>

      {!isOwner ? (
        <div className="settings-callout settings-warning">
          <strong>Owner Access Required</strong>
          <p>Only the first approved owner can manage users and roles. Your current permissions are visible above, but access policy changes are restricted.</p>
        </div>
      ) : null}

      {isOwner ? (
        <>
          <div className="access-bento-grid access-bento-grid-users">
            <section className="access-panel access-panel-list">
              <div className="access-panel-header access-panel-header-row">
                <div className="access-panel-title">
                  <h4>Existing Users</h4>
                </div>
                <div className="button-row">
                  <div className="access-summary-pill">{sortedUsers.length} Active Identities</div>
                  <button type="button" onClick={() => setShowAddUserForm((existing) => !existing)}>
                    {showAddUserForm ? "Close Add User" : "Add User"}
                  </button>
                </div>
              </div>

              {showAddUserForm ? (
                <form className="stack compact-form access-inline-form" onSubmit={handleCreateUser}>
                  <div className="panel-heading">
                    <h3>Add User</h3>
                    <p>Approve a person by email or by the exact identity value your OIDC provider returns.</p>
                  </div>
                  <label>
                    Email / Identity
                    <input value={userEmail} onChange={(event) => setUserEmail(event.target.value)} placeholder="teammate@example.com or teammate" />
                  </label>
                  <label>
                    Display Name
                    <input value={userDisplayName} onChange={(event) => setUserDisplayName(event.target.value)} placeholder="Optional friendly name" />
                  </label>
                  <div className="button-row">
                    <button type="submit" disabled={actionPending === "create-user" || !userEmail.trim()}>
                      {actionPending === "create-user" ? "Adding..." : "Add User"}
                    </button>
                  </div>
                </form>
              ) : null}

              <div className="stack">
                {sortedUsers.map((user) => {
                  const assignedRoles = (assignmentsByUserId.get(user.id) ?? [])
                    .map((roleId) => roleMap.get(roleId))
                    .filter((entry): entry is Role => Boolean(entry));
                  const userLabel = user.displayName || user.email;
                  const initials = getUserInitials(user.displayName || user.email);

                  return (
                    <article className="access-user-card" key={user.id}>
                      <div className="access-user-main">
                        <div className="access-user-ident">
                          <div className="access-user-avatar">{initials}</div>
                          <div className="access-user-copy">
                            <strong>
                              {userLabel}
                              {user.isOwner ? <span className="access-user-badge">Owner</span> : null}
                            </strong>
                            <p>{user.email} • ID: {user.id}</p>
                          </div>
                        </div>
                        <div className="access-chip-row">
                          {assignedRoles.map((role) => (
                            <span className="access-chip" key={`${user.id}:${role.id}`}>
                              {role.name}
                              <button
                                type="button"
                                className="chip-action"
                                disabled={actionPending === `unassign-role:${user.id}:${role.id}`}
                                onClick={() => {
                                  void runOwnerAction(`unassign-role:${user.id}:${role.id}`, async () => {
                                    await api.unassignRoleFromUser(user.id, role.id);
                                  });
                                }}
                              >
                                ×
                              </button>
                            </span>
                          ))}
                          <button
                            type="button"
                            className="access-chip access-chip-add"
                            onClick={() => {
                              setAssigningUserId(user.id);
                              setAssignmentRoleId((current) => current || (sortedRoles[0]?.id ?? ""));
                            }}
                          >
                            +
                          </button>
                          {!assignedRoles.length ? <span className="access-chip access-chip-muted">No roles</span> : null}
                        </div>
                        <p>Added: {formatDate(user.createdAt)}</p>
                      </div>
                      <div className="button-row access-user-actions">
                        {!user.isOwner ? (
                          <button
                            type="button"
                            disabled={actionPending === `update-user-id:${user.id}`}
                            onClick={() => {
                              const nextIdentity = window.prompt("Enter the approved email or identity value for this user.", user.email);
                              if (!nextIdentity || nextIdentity.trim() === user.email) {
                                return;
                              }

                              void runOwnerAction(`update-user-id:${user.id}`, async () => {
                                await api.updateAccessUser(user.id, { email: nextIdentity.trim() });
                              });
                            }}
                          >
                            Edit Identity
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="danger"
                          disabled={actionPending === `delete-user:${user.id}` || user.isOwner}
                          onClick={() => {
                            void runOwnerAction(`delete-user:${user.id}`, async () => {
                              await api.deleteAccessUser(user.id);
                            });
                          }}
                        >
                          {user.isOwner ? "Owner" : actionPending === `delete-user:${user.id}` ? "Removing..." : "Remove"}
                        </button>
                      </div>
                    </article>
                  );
                })}
                {!sortedUsers.length ? <p className="empty-state">No approved users exist yet.</p> : null}
              </div>
            </section>
          </div>

          <div className="access-bento-grid access-bento-grid-bottom">
            <section className="access-panel access-panel-roles">
              <div className="access-panel-header access-panel-header-row">
                <div className="access-panel-title">
                  <h4>Defined Roles</h4>
                </div>
                <button
                  type="button"
                  className="access-panel-action"
                  onClick={() => {
                    setEditingRoleId(null);
                    setRoleName("");
                    setRoleDescription("");
                    setGrantResourceType("global");
                    setGrantResourceId("*");
                    setSelectedPermissions([]);
                    setDraftGrants([]);
                    setShowRoleEditor(true);
                  }}
                >
                  Add Role
                </button>
              </div>

              <div className="stack">
              {orderedRoles.map((role) => (
                <article className="access-role-card" key={role.id}>
                  <div className="access-card-main">
                    <strong>
                      {role.name}
                      {role.id.startsWith("builtin-") ? <span className="access-user-badge">Default</span> : null}
                    </strong>
                    {role.description ? <p>{role.description}</p> : null}
                    <p>Rules: {role.grants.length}</p>
                    <div className="access-chip-row">
                      {role.grants.flatMap((grant) => grant.permissions.map((permission) => {
                        const label = grant.resourceType === "global"
                          ? `Entire app: ${permission}`
                          : `${instances.find((instance) => instance.id === grant.resourceId)?.name || grant.resourceId}: ${permission}`;
                        return (
                          <span className="access-chip" key={`${role.id}:${grant.resourceType}:${grant.resourceId}:${permission}`}>
                            {label}
                          </span>
                        );
                      }))}
                    </div>
                    <p>Updated: {formatDate(role.updatedAt)}</p>
                  </div>
                  <div className="button-row">
                    <button type="button" onClick={() => startEditingRole(role)} disabled={role.id.startsWith("builtin-")}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={role.id.startsWith("builtin-") || actionPending === `delete-role:${role.id}`}
                      onClick={() => {
                        void runOwnerAction(`delete-role:${role.id}`, async () => {
                          await api.deleteRole(role.id);
                          if (editingRoleId === role.id) {
                            resetRoleEditor();
                          }
                        });
                      }}
                    >
                      {actionPending === `delete-role:${role.id}` ? "Removing..." : "Delete"}
                    </button>
                  </div>
                </article>
              ))}
              {!orderedRoles.length ? <p className="empty-state">No roles have been created yet.</p> : null}
              </div>
            </section>
          </div>

          <div className="access-alert">
            <strong>Critical Security Setting</strong>
            <p>
              Changing roles for identities with owner-level access can change who controls the cluster. Review grants
              carefully before removing elevated users or broad global permissions.
            </p>
            </div>
        </>
      ) : null}

      {assigningUserId ? (
        <div className="access-modal-backdrop" role="presentation" onClick={() => setAssigningUserId(null)}>
          <div className="access-modal" role="dialog" aria-modal="true" aria-labelledby="assign-role-title" onClick={(event) => event.stopPropagation()}>
            <form className="stack compact-form" onSubmit={handleAssignRole}>
              <div className="panel-heading">
                <h3 id="assign-role-title">Assign Role</h3>
                <p>
                  Assign a role to {sortedUsers.find((user) => user.id === assigningUserId)?.displayName
                    || sortedUsers.find((user) => user.id === assigningUserId)?.email
                    || "selected user"}.
                </p>
              </div>
              <label>
                Role
                <select value={assignmentRoleId} onChange={(event) => setAssignmentRoleId(event.target.value)}>
                  <option value="" disabled>Select a role</option>
                  {sortedRoles.map((role) => (
                    <option key={role.id} value={role.id}>{role.name}</option>
                  ))}
                </select>
              </label>
              <div className="button-row">
                <button type="submit" disabled={actionPending === "assign-role" || !assignmentRoleId}>
                  {actionPending === "assign-role" ? "Assigning..." : "Assign Role"}
                </button>
                <button type="button" className="danger" onClick={() => setAssigningUserId(null)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {showRoleEditor ? (
        <div className="access-modal-backdrop" role="presentation" onClick={resetRoleEditor}>
          <div className="access-modal access-role-modal" role="dialog" aria-modal="true" aria-labelledby="role-editor-title" onClick={(event) => event.stopPropagation()}>
            <form className="stack compact-form" onSubmit={handleSaveRole}>
              <div className="panel-heading">
                <h3 id="role-editor-title">{editingRoleId ? "Edit Role" : "Add Role"}</h3>
                <p>Create reusable permission bundles, then assign them from the user rows.</p>
              </div>

              <label>
                Name
                <input value={roleName} onChange={(event) => setRoleName(event.target.value)} placeholder="Instance Viewer" />
              </label>
              <label>
                Description
                <textarea value={roleDescription} onChange={(event) => setRoleDescription(event.target.value)} placeholder="Optional notes about what this role is for" />
              </label>

              <div className="settings-inline-tabs" role="tablist" aria-label="Grant scope">
                <button type="button" className={grantResourceType === "global" ? "settings-inline-tab is-active" : "settings-inline-tab"} onClick={() => setGrantResourceType("global")}>
                  Global
                </button>
                <button type="button" className={grantResourceType === "instance" ? "settings-inline-tab is-active" : "settings-inline-tab"} onClick={() => setGrantResourceType("instance")}>
                  Instance
                </button>
              </div>

              {grantResourceType === "instance" ? (
                <label>
                  Instance
                  <select value={grantResourceId} onChange={(event) => setGrantResourceId(event.target.value)}>
                    <option value="" disabled>Select an instance</option>
                    {instances.map((instance) => (
                      <option key={instance.id} value={instance.id}>{instance.name}</option>
                    ))}
                  </select>
                </label>
              ) : null}

              <fieldset className="access-permission-grid">
                <legend>Permissions</legend>
                {permissionOptions.map((permission) => (
                  <label className="checkbox-row" key={permission}>
                    <input
                      type="checkbox"
                      checked={selectedPermissions.includes(permission)}
                      onChange={() => togglePermission(permission)}
                    />
                    <span>{permission}</span>
                  </label>
                ))}
              </fieldset>

              <div className="button-row">
                <button type="button" onClick={addDraftGrant} disabled={selectedPermissions.length === 0 || (grantResourceType === "instance" && !grantResourceId)}>
                  Add Grant Rule
                </button>
                <button type="submit" disabled={!roleName.trim() || draftGrants.length === 0 || actionPending === "create-role"}>
                  {editingRoleId ? "Save Role" : "Create Role"}
                </button>
                <button type="button" className="danger" onClick={resetRoleEditor}>
                  Cancel
                </button>
              </div>
            </form>

            <div className="stack">
              {draftGrants.map((grant) => {
                const resourceLabel = grant.resourceType === "global"
                  ? "Entire app"
                  : (instances.find((instance) => instance.id === grant.resourceId)?.name || grant.resourceId);

                return (
                  <article className="access-role-card" key={`${grant.resourceType}:${grant.resourceId}`}>
                    <div className="access-card-main">
                      <strong>{resourceLabel}</strong>
                      <p>{grant.resourceType === "global" ? "Global rule" : "Instance rule"}</p>
                      <div className="access-chip-row">
                        {grant.permissions.map((permission) => (
                          <span className="access-chip" key={`${grant.resourceType}:${grant.resourceId}:${permission}`}>{permission}</span>
                        ))}
                      </div>
                    </div>
                    <div className="button-row">
                      <button
                        type="button"
                        className="danger"
                        onClick={() => {
                          setDraftGrants((existing) => existing.filter((entry) => !(entry.resourceType === grant.resourceType && entry.resourceId === grant.resourceId)));
                        }}
                      >
                        Remove Rule
                      </button>
                    </div>
                  </article>
                );
              })}
              {!draftGrants.length ? <p className="empty-state">No rules added to this role draft yet.</p> : null}
            </div>
          </div>
        </div>
      ) : null}

      {error ? <p className="error-banner">{error}</p> : null}
    </section>
  );
}
