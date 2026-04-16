import { Buffer } from "node:buffer";

import type { ServiceLogSnapshot } from "../types.js";
import { getComposeServiceLogs } from "./docker.service.js";

const services: ServiceLogSnapshot["service"][] = ["api", "web", "traefik", "oauth2-proxy"];

export async function getSystemLogs(tail = 200) {
  const snapshots = await Promise.all(
    services.map(async (service) => {
      try {
        return await getComposeServiceLogs(service, tail);
      } catch (error) {
        return {
          service,
          containerName: null,
          logs: error instanceof Error ? error.message : "Unable to read logs",
        } satisfies ServiceLogSnapshot;
      }
    }),
  );

  return snapshots;
}

export function decodeLogBuffer(data: Buffer | string) {
  return Buffer.isBuffer(data) ? data.toString("utf8") : data;
}
