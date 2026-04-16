import { type Request, Router } from "express";

import { configureOauthSetup, getSetupStatus, updateAuthSetupSchema } from "../services/setup.service.js";

export const setupRouter = Router();

function getCurrentRequestIp(request: Request) {
  const ip = request.ip?.trim();

  if (!ip) {
    return null;
  }

  return ip.startsWith("::ffff:") ? ip.slice(7) : ip;
}

setupRouter.get("/status", async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.json(await getSetupStatus(getCurrentRequestIp(request)));
});

setupRouter.post("/oauth", async (request, response) => {
  const payload = updateAuthSetupSchema.parse(request.body);
  response.status(201).json(await configureOauthSetup(payload));
});
