import { Router } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { createGlobalPermissionGuard } from "../services/authorization.service.js";
import { isAuthProtectionEnabled } from "../services/auth.service.js";
import { getSystemLogs } from "../services/system.service.js";
import { getAppSettings } from "../services/settings.service.js";

export const systemRouter = Router();

systemRouter.get("/health", (_request, response) => {
  response.json({
    ok: true,
    managedNetwork: env.MANAGED_NETWORK,
    dockerSocketPath: env.DOCKER_SOCKET_PATH,
  });
});

systemRouter.get("/summary", createGlobalPermissionGuard(["settings.read"]), async (_request, response) => {
  const settings = await getAppSettings();
  response.json({
    ok: true,
    managedNetwork: env.MANAGED_NETWORK,
    dockerSocketPath: env.DOCKER_SOCKET_PATH,
    customDomain: settings.customDomain,
    authAvailable: settings.auth.available,
    authConfigured: settings.auth.configured,
    authActive: await isAuthProtectionEnabled(),
  });
});

systemRouter.get("/logs", createGlobalPermissionGuard(["system.logs.read"]), async (request, response) => {
  const tail = z.coerce.number().int().positive().max(1000).catch(200).parse(request.query.tail);
  response.json(await getSystemLogs(tail));
});
