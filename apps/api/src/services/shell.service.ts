import Docker from "dockerode";
import type { IncomingMessage } from "node:http";
import { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";

import { env } from "../config/env.js";
import { requireInstancePermissionFromHeaders } from "./authorization.service.js";
import { getInstanceById } from "./instance.service.js";

const docker = new Docker({ socketPath: env.DOCKER_SOCKET_PATH });

type ShellControlMessage = {
  type: "resize";
  cols: number;
  rows: number;
};

type ShellPingMessage = {
  type: "ping";
};

function normalizeForwardedHeader(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0]?.split(",")[0]?.trim() ?? "";
  }

  return value?.split(",")[0]?.trim() ?? "";
}

function getRequestOrigin(request: IncomingMessage) {
  const protocol = normalizeForwardedHeader(request.headers["x-forwarded-proto"]) || "http";
  const host = normalizeForwardedHeader(request.headers["x-forwarded-host"])
    || normalizeForwardedHeader(request.headers.host);

  if (!host) {
    return null;
  }

  return `${protocol}://${host}`.toLowerCase();
}

function hasAllowedWebSocketOrigin(request: IncomingMessage) {
  const originHeader = normalizeForwardedHeader(request.headers.origin);
  const requestOrigin = getRequestOrigin(request);

  if (!originHeader || !requestOrigin) {
    return false;
  }

  try {
    return new URL(originHeader).origin.toLowerCase() === requestOrigin;
  } catch {
    return false;
  }
}

function pickShell(commandLine?: string[] | null) {
  if (commandLine?.some((entry) => entry.includes("bash"))) {
    return "/bin/bash";
  }

  return "/bin/sh";
}

function getShellCommand(shell: string) {
  if (shell.endsWith("bash")) {
    return [shell, "-il"];
  }

  return [shell, "-i"];
}

function parseTerminalSize(url: URL) {
  const cols = Number(url.searchParams.get("cols") ?? "120");
  const rows = Number(url.searchParams.get("rows") ?? "32");

  return {
    cols: Number.isFinite(cols) && cols > 0 ? Math.floor(cols) : 120,
    rows: Number.isFinite(rows) && rows > 0 ? Math.floor(rows) : 32,
  };
}

function isResizeMessage(value: unknown): value is ShellControlMessage {
  if (!value || typeof value !== "object") {
    return false;
  }

  const message = value as Record<string, unknown>;
  return message.type === "resize" && typeof message.cols === "number" && typeof message.rows === "number";
}

function isPingMessage(value: unknown): value is ShellPingMessage {
  if (!value || typeof value !== "object") {
    return false;
  }

  return (value as Record<string, unknown>).type === "ping";
}

export function registerShellServer(server: import("node:http").Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (request: IncomingMessage, socket, head) => {
    const requestOrigin = getRequestOrigin(request);

    if (!requestOrigin) {
      socket.write("HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\n\r\nMissing request host");
      socket.destroy();
      return;
    }

    const url = new URL(request.url ?? "", requestOrigin);

    if (!url.pathname.startsWith("/api/instances/") || !url.pathname.endsWith("/shell")) {
      return;
    }

    if (!hasAllowedWebSocketOrigin(request)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\n\r\nInvalid WebSocket origin");
      socket.destroy();
      return;
    }

    const parts = url.pathname.split("/");
    const instanceId = parts[3];
    const terminalSize = parseTerminalSize(url);

    try {
      const authorization = await requireInstancePermissionFromHeaders(
        request.headers,
        instanceId,
        ["instance.shell.open"],
      );

      if (!authorization.allowed) {
        const statusText = authorization.status === 401
          ? "Unauthorized"
          : authorization.status === 403
            ? "Forbidden"
            : authorization.status === 404
              ? "Not Found"
              : "Error";
        socket.write(`HTTP/1.1 ${authorization.status} ${statusText}\r\nContent-Type: text/plain\r\n\r\n${authorization.message}`);
        socket.destroy();
        return;
      }

      const instance = await getInstanceById(instanceId);

      if (!instance?.containerId) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }

      const container = docker.getContainer(instance.containerId);
      const details = await container.inspect();
      const shell = pickShell(details.Config.Cmd);

      const exec = await container.exec({
        AttachStderr: true,
        AttachStdin: true,
        AttachStdout: true,
        Cmd: getShellCommand(shell),
        Tty: true,
      });

      const stream = (await exec.start({
        hijack: true,
        stdin: true,
        Tty: true,
      })) as Duplex;

      await exec.resize({
        h: terminalSize.rows,
        w: terminalSize.cols,
      });

      wss.handleUpgrade(request, socket, head, (ws) => {
        stream.write(`export TERM=xterm-256color COLUMNS=${terminalSize.cols} LINES=${terminalSize.rows}\n`);
        bridgeSocket(ws, stream, exec);
      });
    } catch (error) {
      console.error(error);
      socket.write("HTTP/1.1 500 Internal Server Error\r\n\r\n");
      socket.destroy();
    }
  });
}

function bridgeSocket(ws: WebSocket, stream: Duplex, exec: Docker.Exec) {
  ws.on("message", (data, isBinary) => {
    if (!isBinary) {
      try {
        const parsed = JSON.parse(data.toString()) as unknown;

        if (isResizeMessage(parsed)) {
          void exec.resize({
            h: Math.max(1, Math.floor(parsed.rows)),
            w: Math.max(1, Math.floor(parsed.cols)),
          });
          return;
        }

        if (isPingMessage(parsed)) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "pong" }));
          }
          return;
        }
      } catch {
        // Fall through to regular shell input when the message is plain text.
      }
    }

    const payload = isBinary ? data : data.toString();
    stream.write(payload);
  });

  ws.on("close", () => {
    stream.end();
    stream.destroy();
  });

  ws.on("error", () => {
    stream.destroy();
  });

  stream.on("data", (chunk: Buffer) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(chunk);
    }
  });

  stream.on("close", () => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.close();
    }
  });

  stream.on("error", (error) => {
    console.error(error);
    if (ws.readyState === WebSocket.OPEN) {
      ws.close(1011, "Shell session failed");
    }
  });
}
