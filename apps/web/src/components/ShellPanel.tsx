import { FitAddon } from "@xterm/addon-fit";
import { useEffect, useRef } from "react";
import { Terminal } from "xterm";
import "xterm/css/xterm.css";

type Props = {
  instanceId: string;
  instanceName: string;
  onClose?: () => void;
  embedded?: boolean;
};

function getShellUrl(instanceId: string, cols: number, rows: number) {
  const configuredBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
  const base = configuredBaseUrl
    ? new URL(configuredBaseUrl, window.location.origin)
    : import.meta.env.DEV
      ? new URL(`${window.location.protocol}//${window.location.hostname}:4000`)
      : new URL(window.location.origin);
  base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  base.pathname = `/api/instances/${instanceId}/shell`;
  base.searchParams.set("cols", String(cols));
  base.searchParams.set("rows", String(rows));
  return base.toString();
}

export function ShellPanel({ instanceId, instanceName, onClose, embedded = false }: Props) {
  const terminalHostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!terminalHostRef.current) {
      return;
    }

    const terminal = new Terminal({
      cursorBlink: true,
      theme: {
        background: "#071019",
        foreground: "#f5f7f8",
      },
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(terminalHostRef.current);
    fitAddon.fit();
    terminal.writeln(`Connecting to ${instanceName}...`);
    terminal.writeln("");

    let socket: WebSocket | null = null;
    let heartbeatTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempts = 0;
    let manualClose = false;

    const clearHeartbeat = () => {
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const clearReconnect = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const sendResize = () => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: "resize",
          cols: terminal.cols,
          rows: terminal.rows,
        }));
      }
    };

    const connect = () => {
      clearReconnect();
      socket = new WebSocket(getShellUrl(instanceId, terminal.cols, terminal.rows));
      socket.binaryType = "arraybuffer";

      socket.onopen = () => {
        reconnectAttempts = 0;
        terminal.focus();
        terminal.writeln(`\r\nConnected to ${instanceName}.`);
        sendResize();
        clearHeartbeat();
        heartbeatTimer = window.setInterval(() => {
          if (socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping" }));
          }
        }, 15000);
      };

      socket.onmessage = (event) => {
        if (typeof event.data === "string") {
          try {
            const parsed = JSON.parse(event.data) as { type?: string };

            if (parsed.type === "pong") {
              return;
            }
          } catch {
            // Fall through to write plain text payloads.
          }
        }

        const data = typeof event.data === "string"
          ? event.data
          : new TextDecoder().decode(event.data);
        terminal.write(data);
      };

      socket.onerror = () => {
        terminal.writeln("");
        terminal.writeln("Shell connection error.");
      };

      socket.onclose = () => {
        clearHeartbeat();

        if (manualClose) {
          terminal.writeln("");
          terminal.writeln("Shell session closed.");
          return;
        }

        reconnectAttempts += 1;
        terminal.writeln("");
        terminal.writeln(`Shell disconnected. Reconnecting (${reconnectAttempts})...`);
        reconnectTimer = window.setTimeout(connect, Math.min(5000, reconnectAttempts * 1000));
      };
    };

    connect();

    const resize = () => {
      fitAddon.fit();
      sendResize();
    };
    window.addEventListener("resize", resize);
    const resizeDisposable = terminal.onResize(({ cols, rows }) => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: "resize",
          cols,
          rows,
        }));
      }
    });

    const disposable = terminal.onData((data) => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(data);
      }
    });

    return () => {
      manualClose = true;
      disposable.dispose();
      resizeDisposable.dispose();
      window.removeEventListener("resize", resize);
      clearHeartbeat();
      clearReconnect();
      socket?.close();
      terminal.dispose();
    };
  }, [instanceId, instanceName]);

  useEffect(() => {
    if (!embedded) {
      return;
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [embedded]);

  const shellBody = (
    <>
      <div className="shell-header">
        <div>
          <h2>{instanceName} Shell</h2>
          <p>Interactive shell session inside the running container.</p>
        </div>
        {onClose ? <button className="danger" onClick={onClose}>Close</button> : null}
      </div>
      <div className="shell-terminal" ref={terminalHostRef} />
    </>
  );

  if (embedded) {
    return <section className="shell-page">{shellBody}</section>;
  }

  return (
    <div className="shell-overlay" onClick={onClose}>
      <section className="shell-modal" onClick={(event) => event.stopPropagation()}>
        {shellBody}
      </section>
    </div>
  );
}
