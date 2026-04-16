import { LogsSection } from "../components/LogsSection";
import { PageHeader } from "../components/PageHeader";
import { useAppData } from "../context/AppDataContext";

export function DashboardPage() {
  const { instances, error, actionError } = useAppData();
  const runningCount = instances.filter((instance) => instance.status === "running").length;
  const stoppedCount = Math.max(instances.length - runningCount, 0);

  return (
    <>
      <PageHeader
        eyebrow="Overview"
        title="Dashboard Overview"
        stats={[
          { label: "Running", value: runningCount, tone: "accent" },
          { label: "Stopped", value: stoppedCount },
        ]}
      />

      <LogsSection />

      {(error || actionError) && <p className="error-banner">{actionError ?? error}</p>}
    </>
  );
}
