import type { IncomingHttpHeaders } from "node:http";
import type { RequestHandler } from "express";

import { env } from "../config/env.js";
import { getStoredAppAuthSettings } from "../utils/database.js";

const AUTH_MARKER_HEADER = "x-clawject-authenticated";
const AUTH_MARKER_VALUE = "true";
const AUTH_PROXY_SECRET_HEADER = "x-clawject-proxy-secret";

function normalizeHeaderValue(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0]?.trim().toLowerCase() ?? "";
  }

  return value?.trim().toLowerCase() ?? "";
}

function readHeaderValue(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0]?.trim() ?? "";
  }

  return value?.trim() ?? "";
}

export async function isAuthProtectionEnabled() {
  const auth = await getStoredAppAuthSettings();
  return auth.configured && Boolean(auth.clientSecret);
}

export async function hasTrustedAuthMarker(headers: IncomingHttpHeaders) {
  if (!(await isAuthProtectionEnabled())) {
    return false;
  }

  const marker = normalizeHeaderValue(headers[AUTH_MARKER_HEADER]);
  const proxySecret = readHeaderValue(headers[AUTH_PROXY_SECRET_HEADER]);

  return marker === AUTH_MARKER_VALUE && proxySecret === env.TRAEFIK_PROXY_SHARED_SECRET;
}

export function createAuthGuard(options?: { exemptPaths?: string[]; exemptPrefixes?: string[] }): RequestHandler {
  const exemptPaths = new Set(options?.exemptPaths ?? []);
  const exemptPrefixes = options?.exemptPrefixes ?? [];

  return async (request, response, next) => {
    if (exemptPaths.has(request.path) || exemptPrefixes.some((prefix) => request.path.startsWith(prefix))) {
      next();
      return;
    }

    if (await hasTrustedAuthMarker(request.headers)) {
      next();
      return;
    }

    response.status(401).json({
      message: "Authentication required",
    });
  };
}

export function createSetupGuard(): RequestHandler {
  return async (request, response, next) => {
    const isHealthPath = request.path === "/system/health";
    const isSetupStatusPath = request.path === "/setup/status";
    const isSetupPath = request.path === "/setup" || request.path.startsWith("/setup/");

    if (isHealthPath || isSetupStatusPath) {
      next();
      return;
    }

    const authEnabled = await isAuthProtectionEnabled();

    if (!authEnabled) {
      if (isSetupPath) {
        next();
        return;
      }

      response.status(403).json({
        message: "Initial OAuth setup is required before this route is available.",
      });
      return;
    }

    if (isSetupPath) {
      response.status(403).json({
        message: "OAuth setup is disabled after authentication has been configured.",
      });
      return;
    }

    next();
  };
}
