import { Router } from "express";
import multer from "multer";

import { createGlobalPermissionGuard } from "../services/authorization.service.js";
import {
  createDriveTemplateFromDrive,
  createDriveTemplateFromDriveSchema,
  createUploadedDrive,
  createUploadedDriveSchema,
  deleteDriveSet,
  deleteDriveTemplate,
  listDriveSets,
  listDriveTemplates,
} from "../services/drive.service.js";

export const driveRouter = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 200 * 1024 * 1024,
  },
});

driveRouter.get("/", createGlobalPermissionGuard(["drives.read"]), async (_request, response) => {
  response.json(await listDriveSets());
});

driveRouter.get("/templates", createGlobalPermissionGuard(["drives.read"]), async (_request, response) => {
  response.json(await listDriveTemplates());
});

driveRouter.post("/templates/upload", createGlobalPermissionGuard(["drives.manage"]), upload.single("archive"), async (request, response) => {
  const payload = createUploadedDriveSchema.parse(request.body);

  if (!request.file) {
    return response.status(400).json({ message: "A .zip drive template archive is required." });
  }

  const template = await createUploadedDrive(payload, request.file);
  response.status(201).json(template);
});

driveRouter.post("/templates/from-drive", createGlobalPermissionGuard(["drives.manage"]), async (request, response) => {
  const payload = createDriveTemplateFromDriveSchema.parse(request.body);
  const template = await createDriveTemplateFromDrive(payload);
  response.status(201).json(template);
});

driveRouter.delete("/:key", createGlobalPermissionGuard(["drives.manage"]), async (request, response) => {
  const drive = await deleteDriveSet(String(request.params.key));

  if (!drive) {
    return response.status(404).json({ message: "Drive set not found" });
  }

  response.json(drive);
});

driveRouter.delete("/templates/:key", createGlobalPermissionGuard(["drives.manage"]), async (request, response) => {
  const template = await deleteDriveTemplate(String(request.params.key));

  if (!template) {
    return response.status(404).json({ message: "Drive template not found" });
  }

  response.json(template);
});
