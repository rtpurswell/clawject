import { useEffect, useState } from "react";

import { api } from "../api/client";
import type { AppSettings, AppSetupStatus, CurrentUserSummary, DriveTemplate, Instance, ManagedDriveSet, SharedSkill } from "../types";

export function useDashboardData() {
  const [instances, setInstances] = useState<Instance[]>([]);
  const [drives, setDrives] = useState<ManagedDriveSet[]>([]);
  const [driveTemplates, setDriveTemplates] = useState<DriveTemplate[]>([]);
  const [skills, setSkills] = useState<SharedSkill[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [setupStatus, setSetupStatus] = useState<AppSetupStatus | null>(null);
  const [currentUser, setCurrentUser] = useState<CurrentUserSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      setLoading(true);
      const setupData = await api.getSetupStatus();
      setSetupStatus(setupData);
      setSettings(setupData.settings);

      if (setupData.setupRequired) {
        setInstances([]);
        setDrives([]);
        setDriveTemplates([]);
        setSkills([]);
        setCurrentUser(null);
        setError(null);
        return;
      }

      const me = await api.getAccessMe();
      const globalPermissions = new Set(me.effectiveGlobalPermissions);
      setCurrentUser(me);

      const [instanceData, driveData, driveTemplateData, skillData] = await Promise.all([
        api.getInstances() as Promise<Instance[]>,
        globalPermissions.has("drives.read") ? api.getDrives() as Promise<ManagedDriveSet[]> : Promise.resolve([]),
        globalPermissions.has("drives.read") ? api.getDriveTemplates() as Promise<DriveTemplate[]> : Promise.resolve([]),
        globalPermissions.has("skills.read") ? api.getSkills() as Promise<SharedSkill[]> : Promise.resolve([]),
      ]);
      setInstances(instanceData);
      setDrives(driveData);
      setDriveTemplates(driveTemplateData);
      setSkills(skillData);
      setError(null);
    } catch (refreshError) {
      setError((refreshError as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  useEffect(() => {
    const needsDashboardTokenRefresh = instances.some((instance) => {
      const dashboardAccess = instance.externalAccess.find((access) => access.kind === "dashboard");

      return Boolean(
        dashboardAccess?.enabled &&
        instance.status === "running" &&
        !instance.dashboardAuthToken,
      );
    });

    if (!needsDashboardTokenRefresh) {
      return;
    }

    const intervalId = window.setInterval(() => {
      void refresh();
    }, 5000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [instances]);

  return {
    instances,
    drives,
    driveTemplates,
    skills,
    settings,
    setupStatus,
    currentUser,
    loading,
    error,
    refresh,
  };
}
