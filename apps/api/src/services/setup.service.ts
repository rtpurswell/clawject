import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { env } from "../config/env.js";
import type { AppSettings, StoredAppAuthSettings } from "../types.js";
import { ensureDir } from "../utils/fileStore.js";
import { getStoredAppAuthSettings, getStoredAppSettings, saveAppSettings, saveStoredAppAuthSettings } from "../utils/database.js";
import { refreshTraefikRoutes } from "./route.service.js";
import { restartComposeService } from "./docker.service.js";

const bootstrapTokenFilePath = path.join(env.DATA_DIR, "bootstrap-token.txt");

function normalizeDomainList(values: string[]) {
  return [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))];
}

const hostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .refine((value) => !value.includes("://"), "Enter only hostnames, without http:// or https://.")
  .refine((value) => !value.includes("/"), "Enter only hostnames, without any path.")
  .refine((value) => !value.includes(":"), "Enter only hostnames, without a port.");

const customDomainSchema = hostnameSchema.refine(
  (value) => /^(?=.{1,253}$)(?!-)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.(?!-)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(value),
  "Enter a valid hostname such as example.com.",
);

const cookieHostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .transform((value) => (value.startsWith(".") ? value : value))
  .refine((value) => !value.includes("://"), "Enter only hostnames, without http:// or https://.")
  .refine((value) => !value.includes("/"), "Enter only hostnames, without any path.")
  .refine((value) => !value.includes(":"), "Enter only hostnames, without a port.")
  .refine((value) => value.replace(/^\./, "").length > 0, "Enter a valid hostname.");

export const updateAuthSetupSchema = z.object({
  provider: z.literal("oidc").default("oidc"),
  customDomain: z.union([customDomainSchema, z.literal("")]).optional().default(""),
  setupToken: z.string().trim().optional().default(""),
  oidcIssuerUrl: z.string().trim().url("Enter a valid OIDC issuer URL."),
  oidcEmailClaim: z.string().trim().min(1, "Enter the OIDC claim name to use for email or user identity.").default("email"),
  clientId: z.string().trim().min(1, "Client ID is required."),
  clientSecret: z.string().trim().optional().default(""),
  redirectUrl: z.string().trim().url("Enter a valid OAuth callback URL."),
  allowedEmailDomains: z.array(hostnameSchema).min(1, "Add at least one allowed email domain.").transform(normalizeDomainList),
  cookieDomains: z.array(cookieHostnameSchema).default([]).transform(normalizeDomainList),
  whitelistDomains: z.array(cookieHostnameSchema).default([]).transform(normalizeDomainList),
  cookieSecure: z.boolean().default(true),
});

function getDefaultDomainLists(customDomain: string) {
  if (!customDomain) {
    return {
      cookieDomains: [],
      whitelistDomains: [],
    };
  }

  return {
    cookieDomains: [customDomain],
    whitelistDomains: [customDomain],
  };
}

export async function getSetupStatus(currentIp?: string | null) {
  const settings = await getStoredAppSettings();
  const setupRequired = !settings.auth.configured;
  const bootstrapToken = setupRequired ? await ensureBootstrapSetupToken() : null;

  return {
    setupRequired,
    authAvailable: true,
    setupTokenRequired: Boolean(bootstrapToken),
    settings: {
      ...settings,
      currentIp: currentIp ?? settings.currentIp ?? null,
    } satisfies AppSettings,
  };
}

function escapeConfigValue(value: string) {
  return JSON.stringify(value);
}

function formatList(values: string[]) {
  return `[${values.map((value) => escapeConfigValue(value)).join(", ")}]`;
}

function buildOauth2ProxyConfig(auth: StoredAppAuthSettings) {
  if (!auth.clientSecret || !auth.cookieSecret || !auth.oidcIssuerUrl || !auth.clientId || !auth.redirectUrl) {
    throw new Error("OAuth2 Proxy cannot be configured until all required OAuth settings are present.");
  }

  return [
    `provider = ${escapeConfigValue(auth.provider)}`,
    `oidc_issuer_url = ${escapeConfigValue(auth.oidcIssuerUrl)}`,
    `oidc_email_claim = ${escapeConfigValue(auth.oidcEmailClaim || "email")}`,
    `client_id = ${escapeConfigValue(auth.clientId)}`,
    `client_secret = ${escapeConfigValue(auth.clientSecret)}`,
    `cookie_secret = ${escapeConfigValue(auth.cookieSecret)}`,
    `redirect_url = ${escapeConfigValue(auth.redirectUrl)}`,
    "http_address = \"0.0.0.0:4180\"",
    "reverse_proxy = true",
    "upstreams = [\"file:///dev/null\"]",
    "scope = \"openid email profile\"",
    "set_xauthrequest = true",
    "skip_provider_button = true",
    "pass_user_headers = true",
    "session_store_type = \"redis\"",
    "redis_connection_url = \"redis://redis:6379/0\"",
    "session_cookie_minimal = true",
    `email_domains = ${formatList(auth.allowedEmailDomains)}`,
    `cookie_domains = ${formatList(auth.cookieDomains)}`,
    `whitelist_domains = ${formatList(auth.whitelistDomains)}`,
    `cookie_secure = ${auth.cookieSecure ? "true" : "false"}`,
    "",
  ].join("\n");
}

async function writeOauth2ProxyConfig(auth: StoredAppAuthSettings) {
  await ensureDir(path.dirname(env.OAUTH2_PROXY_CONFIG_PATH));
  await fs.writeFile(env.OAUTH2_PROXY_CONFIG_PATH, buildOauth2ProxyConfig(auth), "utf8");
}

function generateCookieSecret() {
  return randomBytes(32).toString("hex").slice(0, 32);
}

function generateBootstrapToken() {
  return randomBytes(24).toString("hex");
}

function isValidCookieSecret(secret: string | null | undefined): secret is string {
  if (!secret) {
    return false;
  }

  return secret.length === 16 || secret.length === 24 || secret.length === 32;
}

function getUsableCookieSecret(secret: string | null | undefined): string {
  if (isValidCookieSecret(secret)) {
    return secret;
  }

  return generateCookieSecret();
}

async function readBootstrapToken() {
  try {
    return (await fs.readFile(bootstrapTokenFilePath, "utf8")).trim() || null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }

    throw error;
  }
}

async function writeBootstrapToken(token: string) {
  await ensureDir(path.dirname(bootstrapTokenFilePath));
  await fs.writeFile(bootstrapTokenFilePath, `${token}\n`, { mode: 0o600 });
}

async function deleteBootstrapToken() {
  try {
    await fs.unlink(bootstrapTokenFilePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

function tokensMatch(expected: string, received: string) {
  const expectedBuffer = Buffer.from(expected, "utf8");
  const receivedBuffer = Buffer.from(received, "utf8");

  if (expectedBuffer.length !== receivedBuffer.length) {
    return false;
  }

  return timingSafeEqual(expectedBuffer, receivedBuffer);
}

async function requireValidBootstrapToken(inputToken: string | null | undefined) {
  const storedToken = await ensureBootstrapSetupToken();

  if (!storedToken) {
    throw new Error("The one-time setup token is unavailable. Regenerate it on the server and try again.");
  }

  const normalizedInput = inputToken?.trim() ?? "";
  if (!normalizedInput) {
    throw new Error("Enter the one-time setup token from the server before enabling sign-in.");
  }

  if (!tokensMatch(storedToken, normalizedInput)) {
    throw new Error("The one-time setup token is invalid.");
  }
}

export async function ensureBootstrapSetupToken() {
  const auth = await getStoredAppAuthSettings();

  if (auth.configured && auth.clientSecret) {
    await deleteBootstrapToken();
    return null;
  }

  const existingToken = await readBootstrapToken();
  if (existingToken) {
    return existingToken;
  }

  const token = generateBootstrapToken();
  await writeBootstrapToken(token);
  return token;
}

export async function ensureOauth2ProxyConfig() {
  const auth = await getStoredAppAuthSettings();

  if (!auth.configured) {
    return;
  }

  const nextAuth = isValidCookieSecret(auth.cookieSecret)
    ? auth
    : {
      ...auth,
      cookieSecret: getUsableCookieSecret(auth.cookieSecret),
    };

  if (nextAuth !== auth) {
    await saveStoredAppAuthSettings(nextAuth);
  }

  await writeOauth2ProxyConfig(nextAuth);
}

export async function configureOauthSetup(input: z.infer<typeof updateAuthSetupSchema>) {
  await requireValidBootstrapToken(input.setupToken);

  const current = await getStoredAppAuthSettings();
  const settings = await getStoredAppSettings();
  const defaultDomains = getDefaultDomainLists(input.customDomain);
  const next: StoredAppAuthSettings = {
    configured: true,
    provider: input.provider,
    oidcIssuerUrl: input.oidcIssuerUrl,
    oidcEmailClaim: input.oidcEmailClaim,
    clientId: input.clientId,
    clientSecret: input.clientSecret || current.clientSecret,
    cookieSecret: getUsableCookieSecret(current.cookieSecret),
    redirectUrl: input.redirectUrl,
    allowedEmailDomains: input.allowedEmailDomains,
    cookieDomains: input.cookieDomains.length > 0 ? input.cookieDomains : defaultDomains.cookieDomains,
    whitelistDomains: input.whitelistDomains.length > 0 ? input.whitelistDomains : defaultDomains.whitelistDomains,
    cookieSecure: input.cookieSecure,
  };

  if (!next.clientSecret) {
    throw new Error("Client secret is required before authentication can be enabled.");
  }

  if (next.cookieDomains.length === 0 || next.whitelistDomains.length === 0) {
    throw new Error("Enter a public hostname so Clawject can derive the cookie and whitelist domains.");
  }

  await saveAppSettings({
    ...settings,
    customDomain: input.customDomain || null,
    updatedAt: new Date().toISOString(),
  });
  await saveStoredAppAuthSettings(next);
  await writeOauth2ProxyConfig(next);
  await refreshTraefikRoutes();
  await restartComposeService("oauth2-proxy");
  await deleteBootstrapToken();

  return getStoredAppSettings();
}
