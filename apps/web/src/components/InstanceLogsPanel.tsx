import { useEffect, useState } from "react";

import { api } from "../api/client";
import type { InstanceLogSnapshot } from "../types";

type Props = {
  instanceId: string;
};

export function InstanceLogsPanel({ instanceId }: Props) {
  const [snapshot, setSnapshot] = useState<InstanceLogSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function refreshLogs() {
    try {
      setLoading(true);
      const data = (await api.getInstanceLogs(instanceId, 200)) as InstanceLogSnapshot;
      setSnapshot(data);
      setError(null);
    } catch (caughtError) {
      setError((caughtError as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshLogs();
  }, [instanceId]);

  return (
    <section className="panel">
      <div className="panel-heading panel-heading-row">
        <div>
          <h2>Container Logs</h2>
          <p>Recent logs from this OpenClaw container.</p>
        </div>
        <button onClick={() => void refreshLogs()} disabled={loading}>
          {loading ? "Refreshing..." : "Refresh Logs"}
        </button>
      </div>
      {error ? <p className="error-banner">{error}</p> : null}
      <pre className="log-output">{snapshot?.logs || "No recent logs."}</pre>
    </section>
  );
}

