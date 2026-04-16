import { isIP } from "node:net";
import { z } from "zod";

import type { AppSettings, StoredAppAuthSettings } from "../types.js";
import { getStoredAppAuthSettings, getStoredAppSettings, saveAppSettings, saveStoredAppAuthSettings } from "../utils/database.js";
import { refreshTraefikRoutes } from "./route.service.js";
import { ensureOauth2ProxyConfig, updateAuthSetupSchema } from "./setup.service.js";
import { restartComposeService } from "./docker.service.js";

const customDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .refine((value) => !value.includes("://"), "Enter only the hostname, without http:// or https://.")
  .refine((value) => !value.includes("/"), "Enter only the hostname, without any path.")
  .refine((value) => !value.includes(":"), "Enter only the hostname, without a port.")
  .refine(
    (value) => /^(?=.{1,253}$)(?!-)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.(?!-)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(value),
    "Enter a valid hostname such as example.com.",
  );

function isValidIpOrCidr(value: string) {
  if (isIP(value)) {
    return true;
  }

  const slashIndex = value.indexOf("/");
  if (slashIndex <= 0 || slashIndex === value.length - 1) {
    return false;
  }

  const address = value.slice(0, slashIndex);
  const prefix = Number(value.slice(slashIndex + 1));
  const family = isIP(address);

  if (!Number.isInteger(prefix) || family === 0) {
    return false;
  }

  return family === 4 ? prefix >= 0 && prefix <= 32 : prefix >= 0 && prefix <= 128;
}

function normalizeAllowedIps(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

const allowedIpSchema = z
  .string()
  .trim()
  .refine(isValidIpOrCidr, "Enter valid IP addresses or CIDR ranges such as 203.0.113.10 or 203.0.113.0/24.");

export const updateAppSettingsSchema = z.object({
  customDomain: z.union([customDomainSchema, z.literal(""), z.null()]).transform((value) => value || null),
  ipFilteringEnabled: z.boolean().default(false),
  allowedIps: z.array(allowedIpSchema).default([]).transform(normalizeAllowedIps),
});

export const updateAuthSettingsSchema = updateAuthSetupSchema.pick({
  oidcIssuerUrl: true,
  oidcEmailClaim: true,
  clientId: true,
  clientSecret: true,
  redirectUrl: true,
  allowedEmailDomains: true,
  cookieDomains: true,
  whitelistDomains: true,
  cookieSecure: true,
});

function withCurrentIp(settings: AppSettings, currentIp?: string | null): AppSettings {
  return {
    ...settings,
    currentIp: currentIp ?? null,
  };
}

export async function getAppSettings(currentIp?: string | null) {
  return withCurrentIp(await getStoredAppSettings(), currentIp);
}

export async function updateAppSettings(
  input: z.infer<typeof updateAppSettingsSchema>,
  currentIp?: string | null,
): Promise<AppSettings> {
  const current = await getStoredAppSettings();
  const allowedIps = [...input.allowedIps];

  if (input.ipFilteringEnabled && allowedIps.length === 0 && currentIp && isValidIpOrCidr(currentIp)) {
    allowedIps.push(currentIp);
  }

  if (input.ipFilteringEnabled && allowedIps.length === 0) {
    throw new Error("Add at least one allowed IP before enabling IP filtering.");
  }

  const next: AppSettings = {
    ...current,
    customDomain: input.customDomain,
    ipFilteringEnabled: input.ipFilteringEnabled,
    allowedIps,
    updatedAt: new Date().toISOString(),
  };

  await saveAppSettings(next);
  await refreshTraefikRoutes();

  return withCurrentIp(next, currentIp);
}

export async function updateAuthSettings(input: z.infer<typeof updateAuthSettingsSchema>) {
  const current = await getStoredAppAuthSettings();

  const next: StoredAppAuthSettings = {
    ...current,
    configured: true,
    oidcIssuerUrl: input.oidcIssuerUrl,
    oidcEmailClaim: input.oidcEmailClaim,
    clientId: input.clientId,
    clientSecret: input.clientSecret || current.clientSecret,
    redirectUrl: input.redirectUrl,
    allowedEmailDomains: input.allowedEmailDomains,
    cookieDomains: input.cookieDomains,
    whitelistDomains: input.whitelistDomains,
    cookieSecure: input.cookieSecure,
  };

  if (!next.clientSecret) {
    throw new Error("Client secret is required before authentication can be enabled.");
  }

  if (next.cookieDomains.length === 0 || next.whitelistDomains.length === 0) {
    throw new Error("Cookie domains and redirect whitelist domains are required.");
  }

  await saveStoredAppAuthSettings(next);
  await ensureOauth2ProxyConfig();
  await refreshTraefikRoutes();
  await restartComposeService("oauth2-proxy");

  return getStoredAppSettings();
}
