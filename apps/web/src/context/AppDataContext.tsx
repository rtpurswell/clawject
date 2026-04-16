import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { api } from "../api/client";
import { useDashboardData } from "../hooks/useDashboardData";
import type { Instance, OpenClawImageCatalog } from "../types";

type AppDataContextValue = ReturnType<typeof useAppDataValue>;

const AppDataContext = createContext<AppDataContextValue | null>(null);

function useAppDataValue() {
  const { instances, drives, driveTemplates, skills, settings, setupStatus, currentUser, loading, error, refresh } = useDashboardData();
  const [actionError, setActionError] = useState<string | null>(null);
  const [submittingAuthSetup, setSubmittingAuthSetup] = useState(false);
  const [submittingInstance, setSubmittingInstance] = useState(false);
  const [deletingDriveKey, setDeletingDriveKey] = useState<string | null>(null);
  const [deletingDriveTemplateKey, setDeletingDriveTemplateKey] = useState<string | null>(null);
  const [creatingDriveTemplate, setCreatingDriveTemplate] = useState(false);
  const [convertingDriveTemplate, setConvertingDriveTemplate] = useState(false);
  const [submittingSkill, setSubmittingSkill] = useState(false);
  const [updatingSkillId, setUpdatingSkillId] = useState<string | null>(null);
  const [deletingSkillId, setDeletingSkillId] = useState<string | null>(null);
  const [syncingInstanceSkillId, setSyncingInstanceSkillId] = useState<string | null>(null);
  const [updatingExternalAccessId, setUpdatingExternalAccessId] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingAuthSettings, setSavingAuthSettings] = useState(false);
  const [images, setImages] = useState<OpenClawImageCatalog | null>(null);
  const [imagesLoading, setImagesLoading] = useState(true);
  const [imageError, setImageError] = useState<string | null>(null);
  const [installingImage, setInstallingImage] = useState<string | null>(null);
  const [deletingImage, setDeletingImage] = useState<string | null>(null);

  async function refreshImages() {
    if (!currentUser?.effectiveGlobalPermissions.includes("images.read")) {
      setImages(null);
      setImageError(null);
      setImagesLoading(false);
      return;
    }

    try {
      setImagesLoading(true);
      const imageData = await api.getImages();
      setImages(imageData);
      setImageError(null);
    } catch (caughtError) {
      setImageError((caughtError as Error).message);
    } finally {
      setImagesLoading(false);
    }
  }

  useEffect(() => {
    void refreshImages();
  }, [currentUser?.effectiveGlobalPermissions]);

  async function withRefresh<T>(action: () => Promise<T>, options?: { rethrow?: boolean }) {
    try {
      setActionError(null);
      const result = await action();
      await refresh();
      return result;
    } catch (caughtError) {
      setActionError((caughtError as Error).message);
      if (options?.rethrow) {
        throw caughtError;
      }
      return undefined;
    }
  }

  const value = useMemo(
    () => ({
      instances,
      drives,
      driveTemplates,
      skills,
      settings,
      setupStatus,
      setupRequired: setupStatus?.setupRequired ?? false,
      authAvailable: setupStatus?.authAvailable ?? false,
      currentUser,
      loading,
      error,
      actionError,
      submittingAuthSetup,
      submittingInstance,
      deletingDriveKey,
      deletingDriveTemplateKey,
      creatingDriveTemplate,
      convertingDriveTemplate,
      submittingSkill,
      updatingSkillId,
      deletingSkillId,
      syncingInstanceSkillId,
      updatingExternalAccessId,
      savingSettings,
      savingAuthSettings,
      images,
      imagesLoading,
      imageError,
      installingImage,
      deletingImage,
      refresh,
      refreshImages,
      createInstance: async (payload: {
        name: string;
        image: string;
        driveKey?: string;
        templateKey?: string;
        authSessionState?: string;
        externalAccess?: {
          enabled: boolean;
          allowedOrigins?: string[];
          targetPort?: number;
        };
      }) => {
        setSubmittingInstance(true);
        try {
          const instance = await withRefresh(() => api.createInstance(payload), { rethrow: true });
          if (!instance) {
            throw new Error("Instance creation did not return an instance.");
          }
          return instance;
        } finally {
          setSubmittingInstance(false);
        }
      },
      updateInstanceExternalAccess: async (
        id: string,
        payload: {
          enabled: boolean;
          allowedOrigins?: string[];
          targetPort?: number;
        },
      ) => {
        setUpdatingExternalAccessId(id);
        try {
          await withRefresh(() => api.updateInstanceExternalAccess(id, payload));
        } finally {
          setUpdatingExternalAccessId(null);
        }
      },
      createInstanceCustomExternalAccess: async (
        id: string,
        payload: {
          name: string;
          subPath: string;
          enabled?: boolean;
          allowedOrigins?: string[];
          targetPort: number;
        },
      ) => {
        setUpdatingExternalAccessId(id);
        try {
          await withRefresh(() => api.createInstanceCustomExternalAccess(id, payload));
        } finally {
          setUpdatingExternalAccessId(null);
        }
      },
      updateInstanceCustomExternalAccess: async (
        id: string,
        accessId: string,
        payload: {
          name: string;
          subPath: string;
          enabled: boolean;
          allowedOrigins?: string[];
          targetPort: number;
        },
      ) => {
        setUpdatingExternalAccessId(`${id}:${accessId}`);
        try {
          await withRefresh(() => api.updateInstanceCustomExternalAccess(id, accessId, payload));
        } finally {
          setUpdatingExternalAccessId(null);
        }
      },
      deleteInstanceCustomExternalAccess: async (id: string, accessId: string) => {
        setUpdatingExternalAccessId(`${id}:${accessId}`);
        try {
          await withRefresh(() => api.deleteInstanceCustomExternalAccess(id, accessId));
        } finally {
          setUpdatingExternalAccessId(null);
        }
      },
      startInstance: async (id: string) => {
        await withRefresh(() => api.startInstance(id));
      },
      stopInstance: async (id: string) => {
        await withRefresh(() => api.stopInstance(id));
      },
      restartInstance: async (id: string) => {
        await withRefresh(() => api.restartInstance(id));
      },
      deleteInstance: async (id: string, removeData = false) => {
        await withRefresh(() => api.deleteInstance(id, removeData));
      },
      deleteDrive: async (key: string) => {
        setDeletingDriveKey(key);
        try {
          await withRefresh(() => api.deleteDrive(key));
        } finally {
          setDeletingDriveKey(null);
        }
      },
      deleteDriveTemplate: async (key: string) => {
        setDeletingDriveTemplateKey(key);
        try {
          await withRefresh(() => api.deleteDriveTemplate(key));
        } finally {
          setDeletingDriveTemplateKey(null);
        }
      },
      createDriveTemplate: async (payload: FormData) => {
        setCreatingDriveTemplate(true);
        try {
          await withRefresh(() => api.createDriveTemplate(payload), { rethrow: true });
        } finally {
          setCreatingDriveTemplate(false);
        }
      },
      createDriveTemplateFromDrive: async (payload: { name: string; driveKey: string }) => {
        setConvertingDriveTemplate(true);
        try {
          await withRefresh(() => api.createDriveTemplateFromDrive(payload), { rethrow: true });
        } finally {
          setConvertingDriveTemplate(false);
        }
      },
      createSkill: async (payload: FormData) => {
        setSubmittingSkill(true);
        try {
          await withRefresh(() => api.createSkill(payload));
        } finally {
          setSubmittingSkill(false);
        }
      },
      updateSkill: async (id: string, payload: { name: string; description?: string }) => {
        setUpdatingSkillId(id);
        try {
          await withRefresh(() => api.updateSkill(id, payload));
        } finally {
          setUpdatingSkillId(null);
        }
      },
      replaceSkillArchive: async (id: string, payload: FormData) => {
        setUpdatingSkillId(id);
        try {
          await withRefresh(() => api.replaceSkillArchive(id, payload));
        } finally {
          setUpdatingSkillId(null);
        }
      },
      deleteSkill: async (id: string) => {
        setDeletingSkillId(id);
        try {
          await withRefresh(() => api.deleteSkill(id));
        } finally {
          setDeletingSkillId(null);
        }
      },
      assignSkillToInstance: async (instanceId: string, skillId: string) => {
        setSyncingInstanceSkillId(`${instanceId}:${skillId}`);
        try {
          await withRefresh(() => api.assignInstanceSkill(instanceId, skillId));
        } finally {
          setSyncingInstanceSkillId(null);
        }
      },
      unassignSkillFromInstance: async (instanceId: string, skillId: string) => {
        setSyncingInstanceSkillId(`${instanceId}:${skillId}`);
        try {
          await withRefresh(() => api.unassignInstanceSkill(instanceId, skillId));
        } finally {
          setSyncingInstanceSkillId(null);
        }
      },
      syncInstanceSkills: async (instanceId: string) => {
        setSyncingInstanceSkillId(instanceId);
        try {
          await withRefresh(() => api.syncInstanceSkills(instanceId));
        } finally {
          setSyncingInstanceSkillId(null);
        }
      },
      updateSettings: async (payload: { customDomain: string | null; ipFilteringEnabled: boolean; allowedIps: string[] }) => {
        setSavingSettings(true);
        try {
          await withRefresh(() => api.updateSettings(payload), { rethrow: true });
        } finally {
          setSavingSettings(false);
        }
      },
      updateAuthSettings: async (payload: {
        oidcIssuerUrl: string;
        oidcEmailClaim: string;
        clientId: string;
        clientSecret?: string;
        redirectUrl: string;
        allowedEmailDomains: string[];
        cookieDomains: string[];
        whitelistDomains: string[];
        cookieSecure: boolean;
      }) => {
        setSavingAuthSettings(true);
        try {
          await withRefresh(() => api.updateAuthSettings(payload), { rethrow: true });
        } finally {
          setSavingAuthSettings(false);
        }
      },
      configureOauthSetup: async (payload: {
        provider: "oidc";
        customDomain: string;
        setupToken?: string;
        oidcIssuerUrl: string;
        oidcEmailClaim: string;
        clientId: string;
        clientSecret?: string;
        redirectUrl: string;
        allowedEmailDomains: string[];
        cookieDomains: string[];
        whitelistDomains: string[];
        cookieSecure: boolean;
      }) => {
        setSubmittingAuthSetup(true);
        try {
          setActionError(null);
          await api.configureOauthSetup(payload);
        } catch (caughtError) {
          setActionError((caughtError as Error).message);
          throw caughtError;
        } finally {
          setSubmittingAuthSetup(false);
        }
      },
      installImage: async (image: string) => {
        setInstallingImage(image);
        try {
          setActionError(null);
          const imageData = await api.installImage({ image });
          setImages(imageData);
          setImageError(null);
        } catch (caughtError) {
          setActionError((caughtError as Error).message);
        } finally {
          setInstallingImage(null);
        }
      },
      deleteImage: async (image: string) => {
        setDeletingImage(image);
        try {
          setActionError(null);
          const imageData = await api.deleteImage({ image });
          setImages(imageData);
          setImageError(null);
        } catch (caughtError) {
          setActionError((caughtError as Error).message);
        } finally {
          setDeletingImage(null);
        }
      },
      openShell: (instance: Instance) => {
        const shellUrl = new URL(window.location.href);
        shellUrl.pathname = `/shell/${instance.id}`;
        shellUrl.searchParams.set("name", instance.name);
        window.open(shellUrl.toString(), "_blank", "noopener,noreferrer");
      },
    }),
    [instances, drives, driveTemplates, skills, settings, setupStatus, currentUser, loading, error, actionError, submittingAuthSetup, submittingInstance, deletingDriveKey, deletingDriveTemplateKey, creatingDriveTemplate, convertingDriveTemplate, submittingSkill, updatingSkillId, deletingSkillId, syncingInstanceSkillId, updatingExternalAccessId, savingSettings, savingAuthSettings, images, imagesLoading, imageError, installingImage, deletingImage, refresh],
  );

  return value;
}

export function AppDataProvider({ children }: { children: ReactNode }) {
  return <AppDataContext.Provider value={useAppDataValue()}>{children}</AppDataContext.Provider>;
}

export function useAppData() {
  const context = useContext(AppDataContext);

  if (!context) {
    throw new Error("useAppData must be used inside AppDataProvider");
  }

  return context;
}
