import { type Request, Router } from "express";

import { createGlobalPermissionGuard } from "../services/authorization.service.js";
import { getAppSettings, updateAppSettings, updateAppSettingsSchema, updateAuthSettings, updateAuthSettingsSchema } from "../services/settings.service.js";

export const settingsRouter = Router();

function getCurrentRequestIp(request: Request) {
  const ip = request.ip?.trim();

  if (!ip) {
    return null;
  }

  return ip.startsWith("::ffff:") ? ip.slice(7) : ip;
}

settingsRouter.get("/", createGlobalPermissionGuard(["settings.read"]), async (request, response) => {
  response.json(await getAppSettings(getCurrentRequestIp(request)));
});

settingsRouter.patch("/", createGlobalPermissionGuard(["settings.update"]), async (request, response) => {
  const payload = updateAppSettingsSchema.parse(request.body);
  response.json(await updateAppSettings(payload, getCurrentRequestIp(request)));
});

settingsRouter.patch("/auth", createGlobalPermissionGuard(["settings.update"]), async (request, response) => {
  const payload = updateAuthSettingsSchema.parse(request.body);
  response.json(await updateAuthSettings(payload));
});
