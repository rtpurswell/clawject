import { Router } from "express";
import { z } from "zod";

import {
  createGlobalPermissionGuard,
  createInstancePermissionGuard,
  filterInstancesForAuthorizedUser,
  serializeInstanceForAuthorizedUser,
} from "../services/authorization.service.js";
import {
  completeInstanceCodexOauth,
  completeInstanceCodexOauthSchema,
  createCustomExternalAccessSchema,
  createInstance,
  createInstanceCustomExternalAccess,
  createInstanceSchema,
  deleteInstance,
  deleteInstanceCustomExternalAccess,
  getInstanceLogs,
  listInstances,
  restartInstance,
  startInstanceCodexOauth,
  startInstanceCodexOauthSchema,
  startInstance,
  stopInstance,
  updateCustomExternalAccessSchema,
  updateInstanceCustomExternalAccess,
  updateInstanceExternalAccess,
  updateInstanceExternalAccessSchema,
} from "../services/instance.service.js";
import { assignSharedSkill, listInstanceSharedSkills, syncInstanceSkillLinks, unassignSharedSkill } from "../services/shared-skill.service.js";
import { getStoredInstanceById } from "../utils/database.js";

export const instanceRouter = Router();

const removeDataQuerySchema = z
  .union([z.boolean(), z.enum(["true", "false"])])
  .optional()
  .transform((value) => {
    if (typeof value === "boolean") {
      return value;
    }

    return value === "true";
  });

instanceRouter.get("/", async (_request, response) => {
  const instances = await listInstances();
  response.json(
    filterInstancesForAuthorizedUser(_request, instances).map((instance) =>
      serializeInstanceForAuthorizedUser(_request, instance),
    ),
  );
});

instanceRouter.post("/", createGlobalPermissionGuard(["instances.create"]), async (request, response) => {
  const payload = createInstanceSchema.parse(request.body);
  const instance = await createInstance(payload);
  response.status(201).json(serializeInstanceForAuthorizedUser(request, instance));
});

instanceRouter.post("/oauth/:provider/start", createGlobalPermissionGuard(["instances.create"]), async (request, response) => {
  const payload = startInstanceCodexOauthSchema.parse({
    ...request.body,
    provider: request.params.provider,
  });
  const result = await startInstanceCodexOauth(payload);
  response.json(result);
});

instanceRouter.post("/oauth/:provider/complete", createGlobalPermissionGuard(["instances.create"]), async (request, response) => {
  const payload = completeInstanceCodexOauthSchema.parse({
    ...request.body,
    provider: request.params.provider,
  });
  const result = await completeInstanceCodexOauth(payload);
  response.json(result);
});

instanceRouter.post("/:id/start", createInstancePermissionGuard((request) => String(request.params.id), ["instance.lifecycle"]), async (request, response) => {
  const instance = await startInstance(String(request.params.id));
  if (!instance) {
    return response.status(404).json({ message: "Instance not found" });
  }
  response.json(serializeInstanceForAuthorizedUser(request, instance));
});

instanceRouter.post("/:id/stop", createInstancePermissionGuard((request) => String(request.params.id), ["instance.lifecycle"]), async (request, response) => {
  const instance = await stopInstance(String(request.params.id));
  if (!instance) {
    return response.status(404).json({ message: "Instance not found" });
  }
  response.json(serializeInstanceForAuthorizedUser(request, instance));
});

instanceRouter.post("/:id/restart", createInstancePermissionGuard((request) => String(request.params.id), ["instance.lifecycle"]), async (request, response) => {
  const instance = await restartInstance(String(request.params.id));
  if (!instance) {
    return response.status(404).json({ message: "Instance not found" });
  }
  response.json(serializeInstanceForAuthorizedUser(request, instance));
});

instanceRouter.patch("/:id/external-access", createInstancePermissionGuard((request) => String(request.params.id), ["instance.external-access.update"]), async (request, response) => {
  const payload = updateInstanceExternalAccessSchema.parse(request.body);
  const instance = await updateInstanceExternalAccess(String(request.params.id), payload);

  if (!instance) {
    return response.status(404).json({ message: "Instance not found" });
  }

  response.json(serializeInstanceForAuthorizedUser(request, instance));
});

instanceRouter.post("/:id/external-access/custom", createInstancePermissionGuard((request) => String(request.params.id), ["instance.external-access.update"]), async (request, response) => {
  const payload = createCustomExternalAccessSchema.parse(request.body);
  const instance = await createInstanceCustomExternalAccess(String(request.params.id), payload);

  if (!instance) {
    return response.status(404).json({ message: "Instance not found" });
  }

  response.status(201).json(serializeInstanceForAuthorizedUser(request, instance));
});

instanceRouter.patch("/:id/external-access/custom/:accessId", createInstancePermissionGuard((request) => String(request.params.id), ["instance.external-access.update"]), async (request, response) => {
  const payload = updateCustomExternalAccessSchema.parse(request.body);
  const instance = await updateInstanceCustomExternalAccess(String(request.params.id), String(request.params.accessId), payload);

  if (!instance) {
    return response.status(404).json({ message: "Instance or external access not found" });
  }

  response.json(serializeInstanceForAuthorizedUser(request, instance));
});

instanceRouter.delete("/:id/external-access/custom/:accessId", createInstancePermissionGuard((request) => String(request.params.id), ["instance.external-access.update"]), async (request, response) => {
  const instance = await deleteInstanceCustomExternalAccess(String(request.params.id), String(request.params.accessId));

  if (!instance) {
    return response.status(404).json({ message: "Instance or external access not found" });
  }

  response.json(serializeInstanceForAuthorizedUser(request, instance));
});

instanceRouter.get("/:id/logs", createInstancePermissionGuard((request) => String(request.params.id), ["instance.logs.read"]), async (request, response) => {
  const tail = z.coerce.number().int().positive().max(1000).catch(200).parse(request.query.tail);
  const logs = await getInstanceLogs(String(request.params.id), tail);
  if (!logs) {
    return response.status(404).json({ message: "Instance not found" });
  }
  response.json(logs);
});

instanceRouter.get("/:id/skills", createInstancePermissionGuard((request) => String(request.params.id), ["instance.skills.read"]), async (request, response) => {
  const skills = await listInstanceSharedSkills(String(request.params.id));

  if (!skills) {
    return response.status(404).json({ message: "Instance not found" });
  }

  response.json(skills);
});

instanceRouter.post("/:id/skills/sync", createInstancePermissionGuard((request) => String(request.params.id), ["instance.skills.manage"]), async (request, response) => {
  const instance = await getStoredInstanceById(String(request.params.id));

  if (!instance) {
    return response.status(404).json({ message: "Instance not found" });
  }

  await syncInstanceSkillLinks(instance);
  response.status(204).end();
});

instanceRouter.post("/:id/skills/:skillId", createInstancePermissionGuard((request) => String(request.params.id), ["instance.skills.manage"]), async (request, response) => {
  const skills = await assignSharedSkill(String(request.params.id), String(request.params.skillId));

  if (!skills) {
    return response.status(404).json({ message: "Instance or shared skill not found" });
  }

  response.json(skills);
});

instanceRouter.delete("/:id/skills/:skillId", createInstancePermissionGuard((request) => String(request.params.id), ["instance.skills.manage"]), async (request, response) => {
  const skills = await unassignSharedSkill(String(request.params.id), String(request.params.skillId));

  if (!skills) {
    return response.status(404).json({ message: "Instance not found" });
  }

  response.json(skills);
});

instanceRouter.delete("/:id", createInstancePermissionGuard((request) => String(request.params.id), ["instance.delete"]), async (request, response) => {
  const removeData = removeDataQuerySchema.parse(request.query.removeData);
  const instance = await deleteInstance(String(request.params.id), removeData ?? false);
  if (!instance) {
    return response.status(404).json({ message: "Instance not found" });
  }
  response.json(serializeInstanceForAuthorizedUser(request, instance));
});
