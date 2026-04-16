import { useEffect, useState } from "react";

import { api } from "../api/client";
import type { ServiceLogSnapshot } from "../types";

const labels: Record<ServiceLogSnapshot["service"], string> = {
  api: "API",
  web: "Web",
  traefik: "Traefik",
  "oauth2-proxy": "OAuth2 Proxy",
};

export function LogsSection() {
  const [logs, setLogs] = useState<ServiceLogSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function refreshLogs() {
    try {
      setLoading(true);
      const snapshots = (await api.getLogs(150)) as ServiceLogSnapshot[];
      setLogs(snapshots);
      setError(null);
    } catch (caughtError) {
      setError((caughtError as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshLogs();
  }, []);

  return (
    <section className="panel">
      <div className="panel-heading panel-heading-row">
        <div>
          <h2>Service Logs</h2>
          <p>Recent logs for the API, web app, Traefik, and the auth proxy pulled directly from Docker.</p>
        </div>
        <button onClick={() => void refreshLogs()} disabled={loading}>
          {loading ? "Refreshing..." : "Refresh Logs"}
        </button>
      </div>
      {error ? <p className="error-banner">{error}</p> : null}
      <div className="logs-grid">
        {logs.map((snapshot) => (
          <article key={snapshot.service} className="log-card">
            <div className="instance-title-row">
              <h3>{labels[snapshot.service]}</h3>
              <span className="status-chip status-running">{snapshot.containerName ?? "Unavailable"}</span>
            </div>
            <pre className="log-output">{snapshot.logs || "No recent logs."}</pre>
          </article>
        ))}
      </div>
    </section>
  );
}
