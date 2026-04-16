import type { CorsOptions } from "cors";

import { getStoredAppSettings } from "../utils/database.js";

const LOCAL_DEV_ORIGINS = new Set([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

function buildAllowedOrigins(customDomain: string | null) {
  const origins = new Set(LOCAL_DEV_ORIGINS);

  if (customDomain) {
    origins.add(`https://${customDomain}`);
  }

  return origins;
}

export function createCorsOptions(): CorsOptions {
  return {
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }

      getStoredAppSettings()
        .then((settings) => {
          const allowedOrigins = buildAllowedOrigins(settings.customDomain);
          callback(null, allowedOrigins.has(origin));
        })
        .catch((error) => {
          callback(error);
        });
    },
    optionsSuccessStatus: 204,
  };
}
