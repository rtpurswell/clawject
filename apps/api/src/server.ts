import "express-async-errors";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import http from "node:http";
import morgan from "morgan";
import { ZodError } from "zod";

import { env } from "./config/env.js";
import { accessRouter } from "./routes/access.routes.js";
import { authzRouter } from "./routes/authz.routes.js";
import { driveRouter } from "./routes/drive.routes.js";
import { imageRouter } from "./routes/image.routes.js";
import { instanceRouter } from "./routes/instance.routes.js";
import { settingsRouter } from "./routes/settings.routes.js";
import { setupRouter } from "./routes/setup.routes.js";
import { createSetupGuard } from "./services/auth.service.js";
import { createCurrentUserMiddleware } from "./services/authorization.service.js";
import { createCorsOptions } from "./services/cors.service.js";
import { skillRouter } from "./routes/skill.routes.js";
import { ensureBootstrapSetupToken, ensureOauth2ProxyConfig } from "./services/setup.service.js";
import { systemRouter } from "./routes/system.routes.js";
import { reconcileInstances } from "./services/instance.service.js";
import { refreshTraefikRoutes } from "./services/route.service.js";
import { listSharedSkills, syncInstanceSkillLinks } from "./services/shared-skill.service.js";
import { listStoredInstances } from "./utils/database.js";
import { registerShellServer } from "./services/shell.service.js";

const app = express();

app.set("trust proxy", 1);
app.use(helmet());
app.use(cors(createCorsOptions()));
app.use(express.json());
app.use(morgan("dev"));

app.use("/api", createSetupGuard());
app.use("/api", createCurrentUserMiddleware({
  exemptPaths: ["/system/health", "/setup/status"],
  exemptPrefixes: ["/setup/", "/authz/"],
}));

app.use("/api/access", accessRouter);
app.use("/api/authz", authzRouter);
app.use("/api/system", systemRouter);
app.use("/api/setup", setupRouter);
app.use("/api/settings", settingsRouter);
app.use("/api/images", imageRouter);
app.use("/api/instances", instanceRouter);
app.use("/api/drives", driveRouter);
app.use("/api/skills", skillRouter);

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  if (error instanceof ZodError) {
    return response.status(400).json({
      message: "Invalid request payload",
      issues: error.issues,
    });
  }

  console.error(error);

  return response.status(500).json({
    message: error instanceof Error ? error.message : "Unexpected server error",
  });
});

const server = http.createServer(app);

registerShellServer(server);

async function bootstrap() {
  await ensureBootstrapSetupToken();
  await ensureOauth2ProxyConfig();
  await reconcileInstances();
  await listSharedSkills();
  const instances = await listStoredInstances();
  await refreshTraefikRoutes();
  for (const instance of instances) {
    try {
      await syncInstanceSkillLinks(instance);
    } catch (error) {
      console.warn(`Shared skill sync skipped for ${instance.name}:`, error instanceof Error ? error.message : error);
    }
  }

  server.listen(env.PORT, () => {
    console.log(`API listening on port ${env.PORT}`);
  });
}

bootstrap().catch((error) => {
  console.error("API bootstrap failed", error);
  process.exit(1);
});
