import { baseUrl } from "../api/client";
import type { Instance, InstanceExternalAccess } from "../types";

function getDefaultOrigin() {
  if (typeof window !== "undefined" && !import.meta.env.DEV) {
    return window.location.origin;
  }

  return new URL(baseUrl).origin;
}

export function getSuggestedOrigin() {
  return getDefaultOrigin();
}

function getGatewayUrl(url: URL) {
  const gatewayUrl = new URL(url.toString());
  gatewayUrl.protocol = gatewayUrl.protocol === "https:" ? "wss:" : "ws:";
  return gatewayUrl.toString();
}

export function getAccessUrl(instance: Instance, access: InstanceExternalAccess) {
  const pathname = access.kind === "dashboard"
    ? `${instance.id}/${access.subPath}/`
    : `${instance.id}/${access.subPath}`;
  const url = new URL(`${getDefaultOrigin()}/${pathname}`);

  if (access.kind === "dashboard") {
    if (!instance.canOpenDashboard) {
      return null;
    }

    url.searchParams.set("gatewayUrl", getGatewayUrl(url));

    if (instance.dashboardAuthToken) {
      url.hash = `token=${instance.dashboardAuthToken}`;
    }
  }

  return url.toString();
}
