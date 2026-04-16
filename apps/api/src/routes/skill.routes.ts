import { Router } from "express";
import multer from "multer";

import { createGlobalPermissionGuard } from "../services/authorization.service.js";
import { createSharedSkill, createSharedSkillSchema, deleteSharedSkill, listSharedSkills, replaceSharedSkillArchive, updateSharedSkill, updateSharedSkillSchema } from "../services/shared-skill.service.js";

export const skillRouter = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024,
  },
});

skillRouter.get("/", createGlobalPermissionGuard(["skills.read"]), async (_request, response) => {
  response.json(await listSharedSkills());
});

skillRouter.post("/", createGlobalPermissionGuard(["skills.manage"]), upload.single("archive"), async (request, response) => {
  const payload = createSharedSkillSchema.parse(request.body);
  if (!request.file) {
    return response.status(400).json({ message: "A .skill or .zip archive is required." });
  }
  const skill = await createSharedSkill(payload, request.file);
  response.status(201).json(skill);
});

skillRouter.patch("/:id", createGlobalPermissionGuard(["skills.manage"]), async (request, response) => {
  const payload = updateSharedSkillSchema.parse(request.body);
  const skill = await updateSharedSkill(String(request.params.id), payload);

  if (!skill) {
    return response.status(404).json({ message: "Shared skill not found" });
  }

  response.json(skill);
});

skillRouter.post("/:id/archive", createGlobalPermissionGuard(["skills.manage"]), upload.single("archive"), async (request, response) => {
  if (!request.file) {
    return response.status(400).json({ message: "A .skill or .zip archive is required." });
  }

  const skill = await replaceSharedSkillArchive(String(request.params.id), request.file);

  if (!skill) {
    return response.status(404).json({ message: "Shared skill not found" });
  }

  response.json(skill);
});

skillRouter.delete("/:id", createGlobalPermissionGuard(["skills.manage"]), async (request, response) => {
  const skill = await deleteSharedSkill(String(request.params.id));

  if (!skill) {
    return response.status(404).json({ message: "Shared skill not found" });
  }

  response.json(skill);
});
