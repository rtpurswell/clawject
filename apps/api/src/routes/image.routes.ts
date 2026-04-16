import { Router } from "express";

import { createGlobalPermissionGuard } from "../services/authorization.service.js";
import { deleteOpenClawImage, installOpenClawImage, listOpenClawImages } from "../services/image.service.js";

export const imageRouter = Router();

imageRouter.get("/", createGlobalPermissionGuard(["images.read"]), async (_request, response) => {
  response.json(await listOpenClawImages());
});

imageRouter.post("/install", createGlobalPermissionGuard(["images.manage"]), async (request, response) => {
  response.status(201).json(await installOpenClawImage(request.body));
});

imageRouter.delete("/", createGlobalPermissionGuard(["images.manage"]), async (request, response) => {
  response.json(await deleteOpenClawImage(request.body));
});
