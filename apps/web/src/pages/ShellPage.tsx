import { useMemo } from "react";

import { ShellPanel } from "../components/ShellPanel";

type Props = {
  instanceId: string;
};

export function ShellPage({ instanceId }: Props) {
  const shellName = useMemo(
    () => new URLSearchParams(window.location.search).get("name") ?? "Container",
    [],
  );

  return <ShellPanel instanceId={instanceId} instanceName={shellName} embedded />;
}

