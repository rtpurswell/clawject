import type { IncomingHttpHeaders } from "node:http";
import type { RequestHandler } from "express";

import { getStoredAppAuthSettings } from "../utils/database.js";

const AUTH_MARKER_HEADER = "x-clawject-authenticated";
const AUTH_MARKER_VALUE = "true";
const FORWARDED_IDENTITY_HEADERS = [
  "x-auth-request-email",
  "x-auth-request-user",
  "x-forwarded-email",
  "x-forwarded-user",
] as const;

function normalizeHeaderValue(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0]?.trim().toLowerCase() ?? "";
  }

  return value?.trim().toLowerCase() ?? "";
}

export async function isAuthProtectionEnabled() {
  const auth = await getStoredAppAuthSettings();
  return auth.configured && Boolean(auth.clientSecret);
}

export async function hasTrustedAuthMarker(headers: IncomingHttpHeaders) {
  if (!(await isAuthProtectionEnabled())) {
    return false;
  }

  if (normalizeHeaderValue(headers[AUTH_MARKER_HEADER]) === AUTH_MARKER_VALUE) {
    return true;
  }

  return FORWARDED_IDENTITY_HEADERS.some((headerName) => normalizeHeaderValue(headers[headerName]).length > 0);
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
