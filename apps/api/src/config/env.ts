import path from "node:path";
import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().default(4000),
  DATA_DIR: z.string().default(path.resolve(process.cwd(), "data")),
  DOCKER_SOCKET_PATH: z.string().default("/var/run/docker.sock"),
  DEFAULT_OPENCLAW_IMAGE: z.string().default("ghcr.io/openclaw/openclaw:latest"),
  OPENAI_CODEX_CLIENT_ID: z.string().default("app_EMoamEEZ73f0CkXaXp7hrann"),
  OPENAI_CODEX_AUTH_BASE_URL: z.string().default("https://auth.openai.com/oauth/authorize"),
  OPENAI_CODEX_TOKEN_URL: z.string().default("https://auth.openai.com/oauth/token"),
  OPENAI_CODEX_USERINFO_URL: z.string().default("https://auth0.openai.com/userinfo"),
  MANAGED_NETWORK: z.string().default("clawject"),
  MANAGED_DRIVE_TEMPLATE_VOLUME: z.string().default("clawject-instance-template"),
  OAUTH2_PROXY_IMAGE: z.string().default("quay.io/oauth2-proxy/oauth2-proxy:v7.6.0"),
  OAUTH2_PROXY_CONFIG_PATH: z.string().default(path.resolve(process.cwd(), "data/oauth2-proxy.cfg")),
  SHARED_SKILLS_VOLUME: z.string().default("clawject-shared-skills"),
  SHARED_SKILLS_API_PATH: z.string().default("/app/shared-skills"),
  SHARED_SKILLS_MOUNT_PATH: z.string().default("/clawject/shared-skills"),
  TRAEFIK_PROXY_SHARED_SECRET: z.string().min(32, "TRAEFIK_PROXY_SHARED_SECRET must be set to a long random value."),
  TRAEFIK_DYNAMIC_CONFIG_PATH: z.string().default(
    path.resolve(process.cwd(), "../../infra/traefik/dynamic/openclaw-routes.yml"),
  ),
});

export const env = envSchema.parse(process.env);
