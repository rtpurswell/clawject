import { Router } from "express";

import { requireInstancePermissionFromHeaders } from "../services/authorization.service.js";

export const authzRouter = Router();

authzRouter.get("/instances/:id/dashboard", async (request, response) => {
  const authorization = await requireInstancePermissionFromHeaders(
    request.headers,
    request.params.id,
    ["instance.dashboard.open"],
  );

  if (!authorization.allowed) {
    response.status(authorization.status).json({ message: authorization.message });
    return;
  }

  response.status(204).end();
});
