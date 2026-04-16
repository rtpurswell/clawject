import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";

import { api } from "../api/client";
import type { DriveTemplate, Instance, InstanceAuthProviderId, InstalledOpenClawImage, ManagedDriveSet } from "../types";
import { getSuggestedOrigin } from "../utils/externalAccess";

type Props = {
  onCreate: (payload: {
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
  }) => Promise<Instance>;
  onClose: () => void;
  installedImages: InstalledOpenClawImage[];
  drives: ManagedDriveSet[];
  driveTemplates: DriveTemplate[];
  imagesLoading?: boolean;
  submitting?: boolean;
};

const MODEL_OPTIONS = [
  { id: "gpt-5.4", label: "gpt-5.4" },
  { id: "gpt-5.4-mini", label: "GPT-5.4-Mini" },
  { id: "gpt-5.2", label: "gpt-5.2" },
] as const;

const AUTH_PROVIDER_OPTIONS: Array<{
  id: InstanceAuthProviderId;
  label: string;
  description: string;
}> = [
  {
    id: "openai-codex",
    label: "OpenAI Codex",
    description: "Uses the same paste-back OAuth flow as OpenClaw, then seeds the managed volume before the container is created.",
  },
];

type WizardStep = 1 | 2 | 3;
type DriveMode = "new" | "existing";

export function InstanceForm({
  onCreate,
  onClose,
  installedImages,
  drives,
  driveTemplates,
  imagesLoading = false,
  submitting = false,
}: Props) {
  const [step, setStep] = useState<WizardStep>(1);
  const [name, setName] = useState("");
  const [image, setImage] = useState(installedImages[0]?.image ?? "");
  const [driveMode, setDriveMode] = useState<DriveMode>("new");
  const [driveKey, setDriveKey] = useState("");
  const [templateKey, setTemplateKey] = useState(driveTemplates[0]?.key ?? "default");
  const [enableExternalAccess, setEnableExternalAccess] = useState(false);
  const [configureProvider, setConfigureProvider] = useState<"yes" | "no">("no");
  const [selectedProvider, setSelectedProvider] = useState<InstanceAuthProviderId>("openai-codex");
  const [selectedModel, setSelectedModel] = useState<(typeof MODEL_OPTIONS)[number]["id"]>("gpt-5.4");
  const [authorizeUrl, setAuthorizeUrl] = useState("");
  const [redirectUri, setRedirectUri] = useState("");
  const [authSessionState, setAuthSessionState] = useState("");
  const [authorizedEmail, setAuthorizedEmail] = useState("");
  const [profileKey, setProfileKey] = useState("");
  const [pastedValue, setPastedValue] = useState("");
  const [preparingOauth, setPreparingOauth] = useState(false);
  const [finishingOauth, setFinishingOauth] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const canSubmitInstance = useMemo(
    () => (
      !imagesLoading
      && installedImages.length > 0
      && Boolean(image.trim())
      && installedImages.some((installedImage) => installedImage.image === image.trim())
    ),
    [image, imagesLoading, installedImages],
  );

  const authComplete = Boolean(authSessionState && authorizedEmail && profileKey);
  const selectedTemplate = driveTemplates.find((template) => template.key === templateKey) ?? driveTemplates[0];

  useEffect(() => {
    if (!installedImages.length) {
      setImage("");
      return;
    }

    setImage((current) => (
      current && installedImages.some((installedImage) => installedImage.image === current)
        ? current
        : installedImages[0]?.image ?? ""
    ));
  }, [installedImages]);

  useEffect(() => {
    setTemplateKey((current) => (
      current && driveTemplates.some((template) => template.key === current)
        ? current
        : driveTemplates[0]?.key ?? "default"
    ));
  }, [driveTemplates]);

  async function handleStartOauth() {
    setPreparingOauth(true);
    setLocalError(null);

    try {
      const oauthSetup = await api.startInstanceCodexOauth(selectedProvider, {
        model: selectedModel,
      });

      setAuthorizeUrl(oauthSetup.authorizeUrl);
      setRedirectUri(oauthSetup.redirectUri);
      setAuthSessionState(oauthSetup.state);
      setAuthorizedEmail("");
      setProfileKey("");
      setPastedValue("");
      setStep(3);
    } catch (caughtError) {
      setLocalError((caughtError as Error).message);
    } finally {
      setPreparingOauth(false);
    }
  }

  async function handleCompleteOauth() {
    if (!authSessionState || !pastedValue.trim()) {
      return;
    }

    setFinishingOauth(true);
    setLocalError(null);

    try {
      const result = await api.completeInstanceCodexOauth(selectedProvider, {
        state: authSessionState,
        pastedValue,
      });

      setAuthSessionState(result.state);
      setAuthorizedEmail(result.email);
      setProfileKey(result.profileKey);
    } catch (caughtError) {
      setLocalError((caughtError as Error).message);
    } finally {
      setFinishingOauth(false);
    }
  }

  async function handleCreateInstance() {
    if (!canSubmitInstance) {
      return;
    }

    await onCreate({
      name,
      image: image.trim(),
      driveKey: driveMode === "existing" ? driveKey || undefined : undefined,
      templateKey: driveMode === "new" ? templateKey : undefined,
      authSessionState: configureProvider === "yes" ? authSessionState : undefined,
      externalAccess: {
        enabled: enableExternalAccess,
        allowedOrigins: enableExternalAccess ? [getSuggestedOrigin()] : [],
        targetPort: 18789,
      },
    });

    onClose();
  }

  return (
    <section className="panel form-grid full-width-wizard">
      <div className="panel-heading-row">
        <div className="panel-heading">
          <h2>New Instance Wizard</h2>
          <p>Create the instance only after any optional provider auth has already been captured and staged for the managed volume.</p>
        </div>
        <button type="button" onClick={onClose}>Close</button>
      </div>

      <div className="instance-wizard-steps">
        <strong className={step === 1 ? "is-active" : undefined}>1. Basics</strong>
        <strong className={step === 2 ? "is-active" : undefined}>2. Provider Setup</strong>
        <strong className={step === 3 ? "is-active" : undefined}>3. Review</strong>
      </div>

      {step === 1 ? (
        <>
          <label>
            Name
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="media-a" required disabled={submitting || preparingOauth || finishingOauth} />
          </label>
          <label>
            Installed Image
            <select value={image} onChange={(event) => setImage(event.target.value)} required disabled={submitting || imagesLoading || !installedImages.length}>
              {installedImages.length ? (
                installedImages.map((installedImage) => (
                  <option key={installedImage.image} value={installedImage.image}>
                    {installedImage.tag} ({installedImage.image})
                  </option>
                ))
              ) : (
                <option value="">No installed images available</option>
              )}
            </select>
          </label>
          <label>
            Drive Strategy
            <select value={driveMode} onChange={(event) => setDriveMode(event.target.value as DriveMode)}>
              <option value="new">Create a new drive from a template</option>
              <option value="existing">Reuse an existing drive</option>
            </select>
          </label>
          {driveMode === "new" ? (
            <label>
              Drive Template
              <select value={templateKey} onChange={(event) => setTemplateKey(event.target.value)}>
                {driveTemplates.map((template) => (
                  <option key={template.key} value={template.key}>
                    {template.label} ({template.source})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Existing Drive
              <select value={driveKey} onChange={(event) => setDriveKey(event.target.value)}>
                <option value="">Select a drive</option>
                {drives.map((drive) => (
                  <option key={drive.key} value={drive.key}>
                    {drive.label} ({drive.kind}{drive.attachmentCount ? `, ${drive.attachmentCount} attached` : ""})
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="checkbox-row">
            <input type="checkbox" checked={enableExternalAccess} onChange={(event) => setEnableExternalAccess(event.target.checked)} />
            <span>Expose the dashboard through Traefik</span>
          </label>
          {!installedImages.length && !imagesLoading ? (
            <p className="empty-state">
              Install an image from the <Link to="/images">Images</Link> page before creating a container.
            </p>
          ) : null}
          <p className="empty-state">OpenClaw data is mounted at `/home/node/.openclaw` for new containers.</p>
          {driveMode === "new" ? (
            <p className="empty-state">New drives are seeded from the selected template before the container starts. Current template: `{selectedTemplate?.label ?? "Default template"}`.</p>
          ) : (
            <p className="empty-state">Reusing a drive keeps the existing contents exactly as-is.</p>
          )}
          <p className="empty-state">Shared drives are allowed, but Clawject only lets one container using a given drive run at a time.</p>
          <p className="empty-state">The dashboard route uses `/{'{instanceId}'}/openclaw` automatically.</p>
          <div className="wizard-actions">
            <button
              type="button"
              disabled={!canSubmitInstance || (driveMode === "existing" && !driveKey) || (driveMode === "new" && !templateKey)}
              onClick={() => setStep(2)}
            >
              Continue
            </button>
          </div>
        </>
      ) : null}

      {step === 2 ? (
        <>
          <label>
            Configure a model and provider before creation?
            <select value={configureProvider} onChange={(event) => setConfigureProvider(event.target.value as "yes" | "no")}>
              <option value="no">No, create the instance only</option>
              <option value="yes">Yes, run provider auth now</option>
            </select>
          </label>

          {configureProvider === "yes" ? (
            <>
              <label>
                Provider
                <select value={selectedProvider} onChange={(event) => setSelectedProvider(event.target.value as InstanceAuthProviderId)}>
                  {AUTH_PROVIDER_OPTIONS.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Default Model
                <select value={selectedModel} onChange={(event) => setSelectedModel(event.target.value as (typeof MODEL_OPTIONS)[number]["id"])}>
                  {MODEL_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="empty-state">{AUTH_PROVIDER_OPTIONS.find((provider) => provider.id === selectedProvider)?.description}</p>
              <p className="empty-state">This step happens before container creation so the managed volume can be seeded with the final config and auth files first.</p>
              <div className="wizard-actions">
                <button type="button" onClick={() => setStep(1)}>Back</button>
                <button type="button" disabled={!canSubmitInstance || preparingOauth} onClick={() => void handleStartOauth()}>
                  {preparingOauth ? "Preparing OAuth..." : "Generate Authorization URL"}
                </button>
                <button type="button" disabled={!canSubmitInstance} onClick={() => setStep(3)}>Skip Auth</button>
              </div>
            </>
          ) : (
            <>
              <p className="empty-state">Skipping provider setup keeps the instance on the default OpenClaw configuration for now.</p>
              <div className="wizard-actions">
                <button type="button" onClick={() => setStep(1)}>Back</button>
                <button type="button" disabled={!canSubmitInstance} onClick={() => setStep(3)}>Continue</button>
              </div>
            </>
          )}
        </>
      ) : null}

      {step === 3 ? (
        <>
          {configureProvider === "yes" ? (
            <>
              <label>
                Redirect URI
                <input value={redirectUri} readOnly />
              </label>
              <label>
                Authorization URL
                <textarea value={authorizeUrl} readOnly rows={6} />
              </label>
              <label>
                Paste the authorization code or full redirect URL
                <textarea
                  value={pastedValue}
                  onChange={(event) => setPastedValue(event.target.value)}
                  rows={4}
                  placeholder="http://localhost:1455/auth/callback?code=...&state=..."
                />
              </label>
              <div className="wizard-actions">
                <button type="button" onClick={() => setStep(2)}>Back</button>
                <button type="button" disabled={!authorizeUrl} onClick={() => window.open(authorizeUrl, "_blank", "noopener,noreferrer")}>
                  Open Authorization
                </button>
                <button type="button" disabled={!pastedValue.trim() || finishingOauth} onClick={() => void handleCompleteOauth()}>
                  {finishingOauth ? "Completing OAuth..." : authComplete ? "Re-run OAuth Completion" : "Complete OAuth"}
                </button>
              </div>
              {authComplete ? (
                <>
                  <p>Authorized <strong>{authorizedEmail}</strong>.</p>
                  <p className="empty-state">Auth profile: `{profileKey}`</p>
                </>
              ) : (
                <p className="empty-state">Finish the paste-back OAuth step before creating the instance.</p>
              )}
            </>
          ) : (
            <p className="empty-state">No provider auth will be applied during creation.</p>
          )}

          <div className="wizard-actions">
            <button type="button" onClick={onClose}>Cancel</button>
            <button
              type="button"
              disabled={submitting || !canSubmitInstance || (configureProvider === "yes" && !authComplete)}
              onClick={() => void handleCreateInstance()}
            >
              {submitting ? "Creating..." : "Create Instance"}
            </button>
          </div>
        </>
      ) : null}

      {localError ? <p className="error-banner">{localError}</p> : null}
    </section>
  );
}
