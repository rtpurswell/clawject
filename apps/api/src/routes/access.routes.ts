import { Router } from "express";

import {
  assignRoleToUser,
  createRole,
  createRoleSchema,
  createLocalUser,
  createOwnerGuard,
  createUserSchema,
  deleteLocalUser,
  deleteRole,
  getCurrentUserSummary,
  listAccessOverview,
  unassignRoleFromUser,
  updateLocalUser,
  updateRole,
  updateRoleSchema,
  updateUserSchema,
} from "../services/authorization.service.js";

export const accessRouter = Router();

accessRouter.get("/me", (request, response) => {
  response.json(getCurrentUserSummary(request));
});

accessRouter.use(createOwnerGuard());

accessRouter.get("/overview", async (_request, response) => {
  response.json(await listAccessOverview());
});

accessRouter.post("/users", async (request, response) => {
  const payload = createUserSchema.parse(request.body);
  response.status(201).json(await createLocalUser(payload));
});

accessRouter.patch("/users/:id", async (request, response) => {
  const payload = updateUserSchema.parse(request.body);
  const user = await updateLocalUser(request.params.id, payload);

  if (!user) {
    response.status(404).json({ message: "User not found" });
    return;
  }

  response.json(user);
});

accessRouter.delete("/users/:id", async (request, response) => {
  const user = await deleteLocalUser(request.params.id);

  if (!user) {
    response.status(404).json({ message: "User not found" });
    return;
  }

  response.json(user);
});

accessRouter.post("/roles", async (request, response) => {
  const payload = createRoleSchema.parse(request.body);
  response.status(201).json(await createRole(payload));
});

accessRouter.patch("/roles/:id", async (request, response) => {
  const payload = updateRoleSchema.parse(request.body);
  const role = await updateRole(request.params.id, payload);

  if (!role) {
    response.status(404).json({ message: "Role not found" });
    return;
  }

  response.json(role);
});

accessRouter.delete("/roles/:id", async (request, response) => {
  const role = await deleteRole(request.params.id);

  if (!role) {
    response.status(404).json({ message: "Role not found" });
    return;
  }

  response.json(role);
});

accessRouter.put("/users/:id/roles/:roleId", async (request, response) => {
  const result = await assignRoleToUser(request.params.id, request.params.roleId);

  if (!result) {
    response.status(404).json({ message: "User or role not found" });
    return;
  }

  response.status(204).end();
});

accessRouter.delete("/users/:id/roles/:roleId", async (request, response) => {
  const result = await unassignRoleFromUser(request.params.id, request.params.roleId);

  if (!result) {
    response.status(404).json({ message: "User or role not found" });
    return;
  }

  response.status(204).end();
});
