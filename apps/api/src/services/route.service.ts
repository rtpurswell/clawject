import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";

import { env } from "../config/env.js";
import type { AppSettings, InstanceExternalAccess, OpenClawInstance } from "../types.js";
import { getStoredAppSettings, listStoredInstances } from "../utils/database.js";
import { ensureDir } from "../utils/fileStore.js";

type TraefikHttpConfig = {
  http: {
    middlewares?: Record<string, unknown>;
    routers: Record<string, unknown>;
    services: Record<string, unknown>;
  };
};

function routeKey(instance: OpenClawInstance, access: InstanceExternalAccess) {
  return `openclaw-${instance.id.slice(0, 8)}-${access.id.slice(0, 8)}`;
}

function instanceDashboardAuthzMiddlewareKey(instance: OpenClawInstance) {
  return `clawject-instance-authz-${instance.id.slice(0, 8)}`;
}

function customRouteCorsMiddlewareKey(instance: OpenClawInstance, access: InstanceExternalAccess) {
  return `clawject-route-cors-${instance.id.slice(0, 8)}-${access.id.slice(0, 8)}`;
}

function buildBasePath(instanceId: string, subPath: string) {
  return `/${instanceId}/${subPath}`;
}

const DASHBOARD_ROUTER_PRIORITY = 1;
const DASHBOARD_DOMAIN_TLS_ROUTER_PRIORITY = 10;
const DASHBOARD_SETUP_ROUTER_PRIORITY = 20;
const DASHBOARD_LOGIN_ROUTER_PRIORITY = 30;
const API_ROUTER_PRIORITY = 1000;
const API_DOMAIN_TLS_ROUTER_PRIORITY = 1100;
const API_SETUP_ROUTER_PRIORITY = 1200;
const HEALTH_ROUTER_PRIORITY = 1300;
const HEALTH_DOMAIN_TLS_ROUTER_PRIORITY = 1400;
const OAUTH2_ROUTER_PRIORITY = 1500;
const OAUTH2_DOMAIN_TLS_ROUTER_PRIORITY = 1600;
const INSTANCE_ROUTE_PRIORITY_BASE = 2000;
const DOMAIN_REDIRECT_ROUTER_PRIORITY = 10_000;
const GLOBAL_REDIRECT_ROUTER_PRIORITY = 11_000;

function buildMiddlewareNames(settings: AppSettings, extras: string[] = [], includeAuth = true, authEnabled = false) {
  const names = [...extras];

  if (settings.ipFilteringEnabled && settings.allowedIps.length > 0) {
    names.push("clawject-ip-allowlist");
  }

  if (authEnabled && includeAuth) {
    names.push("clawject-auth-errors", "clawject-auth-verify", "clawject-auth-proxy-marker");
  }

  return names.length > 0 ? names : undefined;
}

function buildTlsConfig() {
  return {
    certResolver: "letsencrypt",
  };
}

function buildBootstrapTlsConfig() {
  return {};
}

function buildSetupDashboardRule() {
  return "Path(`/`) || Path(`/setup`) || PathPrefix(`/setup/`) || PathPrefix(`/assets/`) || Path(`/favicon.ico`)";
}

function buildLoginDashboardRule() {
  return "Path(`/login`) || PathPrefix(`/assets/`) || Path(`/favicon.ico`)";
}

function buildAppDashboardRule() {
  return "PathPrefix(`/`) && !PathPrefix(`/setup`) && !PathPrefix(`/login`)";
}

function buildCustomRouteCorsMiddleware(access: InstanceExternalAccess) {
  if (access.kind !== "custom" || !access.allowedOrigins?.length) {
    return null;
  }

  return {
    headers: {
      accessControlAllowCredentials: true,
      accessControlAllowHeaders: ["*"],
      accessControlAllowMethods: ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"],
      accessControlAllowOriginList: access.allowedOrigins,
      addVaryHeader: true,
    },
  };
}

export function buildTraefikConfig(instances: OpenClawInstance[], settings: AppSettings): TraefikHttpConfig {
  const authEnabled = settings.auth.configured && settings.auth.clientSecretConfigured;
  const setupMode = !authEnabled;
  const middlewares: Record<string, unknown> = {};
  const routers: Record<string, unknown> = {};
  const services: Record<string, unknown> = {};
  const routerMiddlewares = buildMiddlewareNames(settings, [], true, authEnabled);

  if (settings.ipFilteringEnabled && settings.allowedIps.length > 0) {
    middlewares["clawject-ip-allowlist"] = {
      ipAllowList: {
        sourceRange: settings.allowedIps,
      },
    };
  }

  if (authEnabled) {
    middlewares["clawject-auth-errors"] = {
      errors: {
        query: "/login?rd={url}",
        service: "clawject-dashboard",
        status: ["401"],
      },
    };

    middlewares["clawject-auth-verify"] = {
      forwardAuth: {
        address: "http://oauth2-proxy:4180/oauth2/auth",
        authResponseHeaders: [
          "Authorization",
          "X-Auth-Request-Email",
          "X-Auth-Request-User",
          "X-Forwarded-Email",
          "X-Forwarded-User",
        ],
        trustForwardHeader: true,
      },
    };

    middlewares["clawject-auth-proxy-marker"] = {
      headers: {
        customRequestHeaders: {
          "X-Clawject-Authenticated": "true",
          "X-Clawject-Proxy-Secret": env.TRAEFIK_PROXY_SHARED_SECRET,
        },
      },
    };
  }

  middlewares["clawject-https-redirect"] = {
    redirectScheme: {
      scheme: "https",
      permanent: true,
    },
  };

  routers["clawject-https-redirect"] = {
    entryPoints: ["web"],
    middlewares: buildMiddlewareNames(settings, ["clawject-https-redirect"], false, authEnabled),
    priority: GLOBAL_REDIRECT_ROUTER_PRIORITY,
    rule: "PathPrefix(`/`) && !PathPrefix(`/.well-known/acme-challenge/`)",
    service: "clawject-dashboard",
  };

  if (setupMode) {
    routers["clawject-dashboard-setup"] = {
      entryPoints: ["web"],
      ...(buildMiddlewareNames(settings, [], false, authEnabled) ? { middlewares: buildMiddlewareNames(settings, [], false, authEnabled) } : {}),
      priority: DASHBOARD_SETUP_ROUTER_PRIORITY,
      rule: buildSetupDashboardRule(),
      service: "clawject-dashboard",
    };

    routers["clawject-api-setup"] = {
      entryPoints: ["web"],
      ...(buildMiddlewareNames(settings, [], false, authEnabled) ? { middlewares: buildMiddlewareNames(settings, [], false, authEnabled) } : {}),
      priority: API_SETUP_ROUTER_PRIORITY,
      rule: "PathPrefix(`/api/setup`)",
      service: "clawject-api",
    };

    routers["clawject-health"] = {
      entryPoints: ["web"],
      ...(buildMiddlewareNames(settings, [], false, authEnabled) ? { middlewares: buildMiddlewareNames(settings, [], false, authEnabled) } : {}),
      priority: HEALTH_ROUTER_PRIORITY,
      rule: "Path(`/api/system/health`)",
      service: "clawject-api",
    };

    routers["clawject-dashboard-setup-secure"] = {
      entryPoints: ["websecure"],
      ...(buildMiddlewareNames(settings, [], false, authEnabled) ? { middlewares: buildMiddlewareNames(settings, [], false, authEnabled) } : {}),
      priority: DASHBOARD_SETUP_ROUTER_PRIORITY,
      rule: buildSetupDashboardRule(),
      service: "clawject-dashboard",
      tls: buildBootstrapTlsConfig(),
    };

    routers["clawject-api-setup-secure"] = {
      entryPoints: ["websecure"],
      ...(buildMiddlewareNames(settings, [], false, authEnabled) ? { middlewares: buildMiddlewareNames(settings, [], false, authEnabled) } : {}),
      priority: API_SETUP_ROUTER_PRIORITY,
      rule: "PathPrefix(`/api/setup`)",
      service: "clawject-api",
      tls: buildBootstrapTlsConfig(),
    };

    routers["clawject-health-secure"] = {
      entryPoints: ["websecure"],
      ...(buildMiddlewareNames(settings, [], false, authEnabled) ? { middlewares: buildMiddlewareNames(settings, [], false, authEnabled) } : {}),
      priority: HEALTH_ROUTER_PRIORITY,
      rule: "Path(`/api/system/health`)",
      service: "clawject-api",
      tls: buildBootstrapTlsConfig(),
    };
  } else {
    const loginMiddlewares = buildMiddlewareNames(settings, [], false, authEnabled);

    routers["clawject-dashboard-login"] = {
      entryPoints: ["web"],
      ...(loginMiddlewares ? { middlewares: loginMiddlewares } : {}),
      priority: DASHBOARD_LOGIN_ROUTER_PRIORITY,
      rule: buildLoginDashboardRule(),
      service: "clawject-dashboard",
    };

    routers["clawject-dashboard-login-secure"] = {
      entryPoints: ["websecure"],
      ...(loginMiddlewares ? { middlewares: loginMiddlewares } : {}),
      priority: DASHBOARD_LOGIN_ROUTER_PRIORITY,
      rule: buildLoginDashboardRule(),
      service: "clawject-dashboard",
      tls: buildBootstrapTlsConfig(),
    };

    routers["clawject-dashboard"] = {
      entryPoints: ["web"],
      ...(routerMiddlewares ? { middlewares: routerMiddlewares } : {}),
      priority: DASHBOARD_ROUTER_PRIORITY,
      rule: buildAppDashboardRule(),
      service: "clawject-dashboard",
    };

    routers["clawject-dashboard-secure"] = {
      entryPoints: ["websecure"],
      ...(routerMiddlewares ? { middlewares: routerMiddlewares } : {}),
      priority: DASHBOARD_ROUTER_PRIORITY,
      rule: buildAppDashboardRule(),
      service: "clawject-dashboard",
      tls: buildBootstrapTlsConfig(),
    };

    routers["clawject-api"] = {
      entryPoints: ["web"],
      ...(routerMiddlewares ? { middlewares: routerMiddlewares } : {}),
      priority: API_ROUTER_PRIORITY,
      rule: "PathPrefix(`/api`)",
      service: "clawject-api",
    };

    routers["clawject-api-secure"] = {
      entryPoints: ["websecure"],
      ...(routerMiddlewares ? { middlewares: routerMiddlewares } : {}),
      priority: API_ROUTER_PRIORITY,
      rule: "PathPrefix(`/api`)",
      service: "clawject-api",
      tls: buildBootstrapTlsConfig(),
    };
  }

  if (authEnabled) {
    routers["clawject-oauth2"] = {
      entryPoints: ["web"],
      ...(buildMiddlewareNames(settings, [], false, authEnabled) ? { middlewares: buildMiddlewareNames(settings, [], false, authEnabled) } : {}),
      priority: OAUTH2_ROUTER_PRIORITY,
      rule: "PathPrefix(`/oauth2`)",
      service: "clawject-oauth2-proxy",
    };

    routers["clawject-oauth2-secure"] = {
      entryPoints: ["websecure"],
      ...(buildMiddlewareNames(settings, [], false, authEnabled) ? { middlewares: buildMiddlewareNames(settings, [], false, authEnabled) } : {}),
      priority: OAUTH2_ROUTER_PRIORITY,
      rule: "PathPrefix(`/oauth2`)",
      service: "clawject-oauth2-proxy",
      tls: buildBootstrapTlsConfig(),
    };
  }

  if (settings.customDomain) {
    routers["clawject-domain-redirect"] = {
      entryPoints: ["web"],
      middlewares: buildMiddlewareNames(settings, ["clawject-https-redirect"], false, authEnabled),
      priority: DOMAIN_REDIRECT_ROUTER_PRIORITY,
      rule: `Host(\`${settings.customDomain}\`) && !PathPrefix(\`/.well-known/acme-challenge/\`)`,
      service: "clawject-dashboard",
    };

    if (setupMode) {
      const setupMiddlewares = buildMiddlewareNames(settings, [], false, authEnabled);

      routers["clawject-dashboard-setup-domain"] = {
        entryPoints: ["websecure"],
        ...(setupMiddlewares ? { middlewares: setupMiddlewares } : {}),
        priority: DASHBOARD_SETUP_ROUTER_PRIORITY,
        rule: `Host(\`${settings.customDomain}\`) && (${buildSetupDashboardRule()})`,
        service: "clawject-dashboard",
        tls: buildTlsConfig(),
      };

      routers["clawject-api-setup-domain"] = {
        entryPoints: ["websecure"],
        ...(setupMiddlewares ? { middlewares: setupMiddlewares } : {}),
        priority: API_SETUP_ROUTER_PRIORITY,
        rule: `Host(\`${settings.customDomain}\`) && PathPrefix(\`/api/setup\`)`,
        service: "clawject-api",
        tls: buildTlsConfig(),
      };

      routers["clawject-health-domain"] = {
        entryPoints: ["websecure"],
        ...(setupMiddlewares ? { middlewares: setupMiddlewares } : {}),
        priority: HEALTH_DOMAIN_TLS_ROUTER_PRIORITY,
        rule: `Host(\`${settings.customDomain}\`) && Path(\`/api/system/health\`)`,
        service: "clawject-api",
        tls: buildTlsConfig(),
      };
    } else {
      const loginMiddlewares = buildMiddlewareNames(settings, [], false, authEnabled);

      routers["clawject-dashboard-login-domain"] = {
        entryPoints: ["websecure"],
        ...(loginMiddlewares ? { middlewares: loginMiddlewares } : {}),
        priority: DASHBOARD_LOGIN_ROUTER_PRIORITY,
        rule: `Host(\`${settings.customDomain}\`) && (${buildLoginDashboardRule()})`,
        service: "clawject-dashboard",
        tls: buildTlsConfig(),
      };

      routers["clawject-dashboard-domain"] = {
        entryPoints: ["websecure"],
        ...(routerMiddlewares ? { middlewares: routerMiddlewares } : {}),
        priority: DASHBOARD_DOMAIN_TLS_ROUTER_PRIORITY,
        rule: `Host(\`${settings.customDomain}\`) && (${buildAppDashboardRule()})`,
        service: "clawject-dashboard",
        tls: buildTlsConfig(),
      };

      routers["clawject-api-domain"] = {
        entryPoints: ["websecure"],
        ...(routerMiddlewares ? { middlewares: routerMiddlewares } : {}),
        priority: API_DOMAIN_TLS_ROUTER_PRIORITY,
        rule: `Host(\`${settings.customDomain}\`) && PathPrefix(\`/api\`)`,
        service: "clawject-api",
        tls: buildTlsConfig(),
      };
    }

    if (authEnabled) {
      const oauthMiddlewares = buildMiddlewareNames(settings, [], false, authEnabled);

      routers["clawject-oauth2-domain"] = {
        entryPoints: ["websecure"],
        ...(oauthMiddlewares ? { middlewares: oauthMiddlewares } : {}),
        priority: OAUTH2_DOMAIN_TLS_ROUTER_PRIORITY,
        rule: `Host(\`${settings.customDomain}\`) && PathPrefix(\`/oauth2\`)`,
        service: "clawject-oauth2-proxy",
        tls: buildTlsConfig(),
      };
    }
  }

  services["clawject-dashboard"] = {
    loadBalancer: {
      servers: [
        {
          url: "http://web:5173",
        },
      ],
    },
  };

  services["clawject-api"] = {
    loadBalancer: {
      servers: [
        {
          url: "http://api:4000",
        },
      ],
    },
  };

  if (authEnabled) {
    services["clawject-oauth2-proxy"] = {
      loadBalancer: {
        servers: [
          {
            url: "http://oauth2-proxy:4180",
          },
        ],
      },
    };
  }

  if (setupMode) {
    return {
      http: {
        ...(Object.keys(middlewares).length > 0 ? { middlewares } : {}),
        routers,
        services,
      },
    };
  }

  for (const instance of instances) {
    for (const access of instance.externalAccess) {
      if (!access.enabled) {
        continue;
      }

      const key = routeKey(instance, access);
      const basePath = buildBasePath(instance.id, access.subPath);
      const instanceMiddlewares = [
        ...(routerMiddlewares ?? []),
        ...(authEnabled && access.kind === "dashboard" ? [instanceDashboardAuthzMiddlewareKey(instance)] : []),
      ];
      const customRouteCorsMiddleware = buildCustomRouteCorsMiddleware(access);

      if (authEnabled && access.kind === "dashboard") {
        middlewares[instanceDashboardAuthzMiddlewareKey(instance)] = {
          forwardAuth: {
            address: `http://api:4000/api/authz/instances/${instance.id}/dashboard`,
            trustForwardHeader: true,
          },
        };
      }

      if (customRouteCorsMiddleware) {
        const corsMiddlewareKey = customRouteCorsMiddlewareKey(instance, access);
        middlewares[corsMiddlewareKey] = customRouteCorsMiddleware;
        instanceMiddlewares.push(corsMiddlewareKey);
      }

      routers[key] = {
        entryPoints: ["web"],
        ...(instanceMiddlewares.length > 0 ? { middlewares: instanceMiddlewares } : {}),
        priority: INSTANCE_ROUTE_PRIORITY_BASE + basePath.length,
        rule: `PathPrefix(\`${basePath}\`)`,
        service: key,
      };

      services[key] = {
        loadBalancer: {
          servers: [
            {
              url: `http://${instance.containerName}:${access.targetPort}`,
            },
          ],
        },
      };

      if (settings.customDomain) {
        routers[`${key}-domain`] = {
          entryPoints: ["websecure"],
          ...(instanceMiddlewares.length > 0 ? { middlewares: instanceMiddlewares } : {}),
          priority: INSTANCE_ROUTE_PRIORITY_BASE + basePath.length,
          rule: `Host(\`${settings.customDomain}\`) && PathPrefix(\`${basePath}\`)`,
          service: key,
          tls: buildTlsConfig(),
        };
      } else {
        routers[`${key}-secure`] = {
          entryPoints: ["websecure"],
          ...(instanceMiddlewares.length > 0 ? { middlewares: instanceMiddlewares } : {}),
          priority: INSTANCE_ROUTE_PRIORITY_BASE + basePath.length,
          rule: `PathPrefix(\`${basePath}\`)`,
          service: key,
          tls: buildBootstrapTlsConfig(),
        };
      }
    }
  }

  return {
    http: {
      ...(Object.keys(middlewares).length > 0 ? { middlewares } : {}),
      routers,
      services,
    },
  };
}

export async function writeTraefikRoutesYaml(instances: OpenClawInstance[]) {
  const settings = await getStoredAppSettings();
  const yaml = YAML.stringify(buildTraefikConfig(instances, settings));
  await ensureDir(path.dirname(env.TRAEFIK_DYNAMIC_CONFIG_PATH));
  await fs.writeFile(env.TRAEFIK_DYNAMIC_CONFIG_PATH, yaml, "utf8");
}

export async function refreshTraefikRoutes() {
  const instances = await listStoredInstances();
  const settings = await getStoredAppSettings();
  const yaml = YAML.stringify(buildTraefikConfig(instances, settings));
  await ensureDir(path.dirname(env.TRAEFIK_DYNAMIC_CONFIG_PATH));
  await fs.writeFile(env.TRAEFIK_DYNAMIC_CONFIG_PATH, yaml, "utf8");
}
