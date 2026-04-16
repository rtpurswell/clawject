import { FormEvent, useEffect, useMemo, useState } from "react";

import { AccessManagementPanel } from "../components/AccessManagementPanel";
import { useAppData } from "../context/AppDataContext";

function buildOrigin(hostname: string) {
  return `https://${hostname}`;
}

function parseAllowedIps(value: string) {
  return [
    ...new Set(
      value
        .split(/[\n,]+/)
        .map((entry) => entry.trim())
        .filter(Boolean)
    ),
  ];
}

function ipToBytes(value: string) {
  const parts = value.split(".");
  if (parts.length !== 4) {
    return null;
  }

  const bytes = parts.map((part) => Number(part));
  if (bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    return null;
  }

  return bytes;
}

function expandIpv6(value: string) {
  const [head, tail] = value.split("::");
  if (tail !== undefined && value.indexOf("::") !== value.lastIndexOf("::")) {
    return null;
  }

  const headParts = head ? head.split(":").filter(Boolean) : [];
  const tailParts = tail ? tail.split(":").filter(Boolean) : [];

  if (tail === undefined && headParts.length !== 8) {
    return null;
  }

  const missingGroups = 8 - (headParts.length + tailParts.length);
  if (missingGroups < 0) {
    return null;
  }

  const parts =
    tail === undefined
      ? headParts
      : [
          ...headParts,
          ...Array.from({ length: missingGroups }, () => "0"),
          ...tailParts,
        ];

  if (
    parts.length !== 8 ||
    parts.some((part) => !/^[0-9a-fA-F]{1,4}$/.test(part))
  ) {
    return null;
  }

  return parts.map((part) => Number.parseInt(part, 16));
}

function isIpv4(value: string) {
  return ipToBytes(value) !== null;
}

function isIpv6(value: string) {
  return expandIpv6(value) !== null;
}

function ipMatchesCidr(ip: string, cidr: string) {
  const slashIndex = cidr.indexOf("/");
  if (slashIndex === -1) {
    return ip === cidr;
  }

  const baseIp = cidr.slice(0, slashIndex);
  const prefixLength = Number(cidr.slice(slashIndex + 1));

  if (!Number.isInteger(prefixLength)) {
    return false;
  }

  if (isIpv4(ip) && isIpv4(baseIp)) {
    const ipBytes = ipToBytes(ip);
    const baseBytes = ipToBytes(baseIp);
    if (!ipBytes || !baseBytes || prefixLength < 0 || prefixLength > 32) {
      return false;
    }

    let bitsRemaining = prefixLength;
    for (let index = 0; index < 4; index += 1) {
      const mask =
        bitsRemaining >= 8
          ? 0xff
          : bitsRemaining <= 0
          ? 0
          : (0xff << (8 - bitsRemaining)) & 0xff;
      if ((ipBytes[index] & mask) !== (baseBytes[index] & mask)) {
        return false;
      }
      bitsRemaining -= 8;
    }

    return true;
  }

  if (isIpv6(ip) && isIpv6(baseIp)) {
    const ipParts = expandIpv6(ip);
    const baseParts = expandIpv6(baseIp);
    if (!ipParts || !baseParts || prefixLength < 0 || prefixLength > 128) {
      return false;
    }

    let bitsRemaining = prefixLength;
    for (let index = 0; index < 8; index += 1) {
      const mask =
        bitsRemaining >= 16
          ? 0xffff
          : bitsRemaining <= 0
          ? 0
          : (0xffff << (16 - bitsRemaining)) & 0xffff;
      if ((ipParts[index] & mask) !== (baseParts[index] & mask)) {
        return false;
      }
      bitsRemaining -= 16;
    }

    return true;
  }

  return false;
}

export function SettingsPage() {
  const {
    instances,
    settings,
    loading,
    error,
    actionError,
    savingSettings,
    savingAuthSettings,
    updateSettings,
    updateAuthSettings,
  } = useAppData();
  const [activeTab, setActiveTab] = useState<
    "network" | "authentication" | "access"
  >("network");
  const [customDomain, setCustomDomain] = useState(
    settings?.customDomain ?? ""
  );
  const [ipFilteringEnabled, setIpFilteringEnabled] = useState(
    settings?.ipFilteringEnabled ?? false
  );
  const [allowedIpsText, setAllowedIpsText] = useState(
    (settings?.allowedIps ?? []).join("\n")
  );
  const [oidcIssuerUrl, setOidcIssuerUrl] = useState(
    settings?.auth.oidcIssuerUrl ?? ""
  );
  const [oidcEmailClaim, setOidcEmailClaim] = useState(
    settings?.auth.oidcEmailClaim ?? "email"
  );
  const [clientId, setClientId] = useState(settings?.auth.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUrl, setRedirectUrl] = useState(
    settings?.auth.redirectUrl ?? ""
  );
  const [allowedEmailDomainsText, setAllowedEmailDomainsText] = useState(
    (settings?.auth.allowedEmailDomains ?? []).join("\n")
  );
  const [cookieDomainsText, setCookieDomainsText] = useState(
    (settings?.auth.cookieDomains ?? []).join("\n")
  );
  const [whitelistDomainsText, setWhitelistDomainsText] = useState(
    (settings?.auth.whitelistDomains ?? []).join("\n")
  );
  const [cookieSecure, setCookieSecure] = useState(
    settings?.auth.cookieSecure ?? true
  );

  useEffect(() => {
    setCustomDomain(settings?.customDomain ?? "");
    setIpFilteringEnabled(settings?.ipFilteringEnabled ?? false);
    setAllowedIpsText((settings?.allowedIps ?? []).join("\n"));
    setOidcIssuerUrl(settings?.auth.oidcIssuerUrl ?? "");
    setOidcEmailClaim(settings?.auth.oidcEmailClaim ?? "email");
    setClientId(settings?.auth.clientId ?? "");
    setRedirectUrl(settings?.auth.redirectUrl ?? "");
    setAllowedEmailDomainsText(
      (settings?.auth.allowedEmailDomains ?? []).join("\n")
    );
    setCookieDomainsText((settings?.auth.cookieDomains ?? []).join("\n"));
    setWhitelistDomainsText((settings?.auth.whitelistDomains ?? []).join("\n"));
    setCookieSecure(settings?.auth.cookieSecure ?? true);
  }, [
    settings?.allowedIps,
    settings?.auth.allowedEmailDomains,
    settings?.auth.clientId,
    settings?.auth.cookieDomains,
    settings?.auth.cookieSecure,
    settings?.auth.oidcEmailClaim,
    settings?.auth.oidcIssuerUrl,
    settings?.auth.redirectUrl,
    settings?.auth.whitelistDomains,
    settings?.customDomain,
    settings?.ipFilteringEnabled,
  ]);

  const dashboardUrl = useMemo(
    () => (settings?.customDomain ? buildOrigin(settings.customDomain) : null),
    [settings?.customDomain]
  );
  const apiUrl = useMemo(
    () =>
      settings?.customDomain
        ? `${buildOrigin(settings.customDomain)}/api`
        : null,
    [settings?.customDomain]
  );
  const allowedIps = useMemo(
    () => parseAllowedIps(allowedIpsText),
    [allowedIpsText]
  );
  const allowedEmailDomains = useMemo(
    () => parseAllowedIps(allowedEmailDomainsText),
    [allowedEmailDomainsText]
  );
  const cookieDomains = useMemo(
    () => parseAllowedIps(cookieDomainsText),
    [cookieDomainsText]
  );
  const whitelistDomains = useMemo(
    () => parseAllowedIps(whitelistDomainsText),
    [whitelistDomainsText]
  );
  const currentIp = settings?.currentIp?.trim() || null;
  const currentIpIncluded = useMemo(
    () =>
      currentIp
        ? allowedIps.some((entry) => ipMatchesCidr(currentIp, entry))
        : false,
    [allowedIps, currentIp]
  );
  const activeTabLabel =
    activeTab === "network"
      ? "Network"
      : activeTab === "authentication"
      ? "Authentication"
      : "Access Control";

  function addCurrentIp() {
    if (!currentIp || allowedIps.some((entry) => entry === currentIp)) {
      return;
    }

    setAllowedIpsText((existing) => {
      const trimmed = existing.trim();
      return trimmed ? `${trimmed}\n${currentIp}` : currentIp;
    });
  }

  function handleIpFilteringToggle(enabled: boolean) {
    setIpFilteringEnabled(enabled);

    if (enabled && allowedIps.length === 0 && currentIp) {
      setAllowedIpsText(currentIp);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    try {
      await updateSettings({
        customDomain: customDomain.trim() || null,
        ipFilteringEnabled,
        allowedIps,
      });
    } catch {
      // The shared app context already surfaces the error banner.
    }
  }

  async function handleAuthSubmit(event: FormEvent) {
    event.preventDefault();
    try {
      await updateAuthSettings({
        oidcIssuerUrl: oidcIssuerUrl.trim(),
        oidcEmailClaim: oidcEmailClaim.trim(),
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
        redirectUrl: redirectUrl.trim(),
        allowedEmailDomains,
        cookieDomains,
        whitelistDomains,
        cookieSecure,
      });
      setClientSecret("");
    } catch {
      // The shared app context already surfaces the error banner.
    }
  }

  return (
    <>
      <section className="settings-topbar">
        <div className="settings-topbar-row">
          <div className="settings-topbar-main">
            <div>
              <p className="eyebrow">Settings</p>
              <h1>System Settings</h1>
            </div>
            <nav className="settings-top-tabs" aria-label="Settings tabs">
              <button
                type="button"
                className={
                  activeTab === "network"
                    ? "settings-top-tab is-active"
                    : "settings-top-tab"
                }
                onClick={() => setActiveTab("network")}
              >
                Network
              </button>
              <button
                type="button"
                className={
                  activeTab === "authentication"
                    ? "settings-top-tab is-active"
                    : "settings-top-tab"
                }
                onClick={() => setActiveTab("authentication")}
              >
                Authentication
              </button>
              <button
                type="button"
                className={
                  activeTab === "access"
                    ? "settings-top-tab is-active"
                    : "settings-top-tab"
                }
                onClick={() => setActiveTab("access")}
              >
                Access Control
              </button>
            </nav>
          </div>
          <div className="settings-topbar-meta">
            <div className="page-header-badge">
              <span>{activeTabLabel}</span>
              <span>Current Tab</span>
            </div>
            <div className="page-header-badge">
              <span>{settings?.customDomain ? "Configured" : "Pending"}</span>
              <span>Domain</span>
            </div>
            <div
              className={`page-header-badge ${
                settings?.ipFilteringEnabled ? "page-header-badge-accent" : ""
              }`}
            >
              <span>
                {settings?.ipFilteringEnabled ? "Enabled" : "Disabled"}
              </span>
              <span>IP Filter</span>
            </div>
            <div className="page-header-badge">
              <span>{instances.length}</span>
              <span>Instances</span>
            </div>
          </div>
        </div>
      </section>

      {activeTab === "network" ? (
        <section className="settings-panel-grid">
          <form className="panel stack compact-form" onSubmit={handleSubmit}>
            <div className="panel-heading">
              <h2>Network</h2>
              <p>
                Configure the primary hostname, then define which source
                addresses can reach the dashboard, API, and published routes.
              </p>
            </div>

            <label>
              Hostname
              <input
                value={customDomain}
                onChange={(event) => setCustomDomain(event.target.value)}
                placeholder="example.com"
                disabled={loading || savingSettings}
              />
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={ipFilteringEnabled}
                onChange={(event) =>
                  handleIpFilteringToggle(event.target.checked)
                }
                disabled={loading || savingSettings}
              />
              Enable IP allowlist filtering for all Traefik-managed routes
            </label>
            <label>
              Allowed IPs or CIDR ranges
              <textarea
                value={allowedIpsText}
                onChange={(event) => setAllowedIpsText(event.target.value)}
                placeholder={"203.0.113.10\n203.0.113.0/24\n2001:db8::/32"}
                disabled={loading || savingSettings}
              />
            </label>
            <div className="button-row">
              <button
                type="button"
                onClick={addCurrentIp}
                disabled={loading || savingSettings || !currentIp}
              >
                Add Current IP
              </button>
              <button type="submit" disabled={loading || savingSettings}>
                {savingSettings ? "Saving..." : "Save Settings"}
              </button>
            </div>
          </form>

          <div className="stack">
            <article className="settings-info-card">
              <div className="panel-heading">
                <h3>Routing Summary</h3>
                <p>
                  Keep the public entrypoints and recovery path visible while
                  you tune the main domain.
                </p>
              </div>
              <div className="settings-kv-list">
                <div className="settings-kv-item">
                  <span>Dashboard</span>
                  <strong>
                    {dashboardUrl ? (
                      <a href={dashboardUrl} target="_blank" rel="noreferrer">
                        {dashboardUrl}
                      </a>
                    ) : (
                      "Not configured"
                    )}
                  </strong>
                </div>
                <div className="settings-kv-item">
                  <span>API</span>
                  <strong>
                    {apiUrl ? (
                      <a href={apiUrl} target="_blank" rel="noreferrer">
                        {apiUrl}
                      </a>
                    ) : (
                      "Not configured"
                    )}
                  </strong>
                </div>
                <div className="settings-kv-item">
                  <span>Allowlist Entries</span>
                  <strong>{allowedIps.length}</strong>
                </div>
                <div className="settings-kv-item">
                  <span>Bootstrap Access</span>
                  <strong>Server IP over HTTP</strong>
                </div>
              </div>
            </article>

            <article className="settings-callout settings-warning">
              <strong>Lockout warning</strong>
              <p>
                When IP filtering is enabled, any address not in the allowlist
                will be blocked from the dashboard, the API, and published
                instance routes.
              </p>
              <p>Current detected IP: {currentIp ?? "not detected"}</p>
              {ipFilteringEnabled && currentIp && !currentIpIncluded ? (
                <p>
                  Your current IP is not covered by the allowlist yet. Saving
                  now may lock you out.
                </p>
              ) : null}
            </article>
          </div>
        </section>
      ) : activeTab === "authentication" ? (
        <section className="settings-panel-grid">
          <form
            className="panel stack compact-form"
            onSubmit={handleAuthSubmit}
          >
            <div className="panel-heading">
              <h2>Authentication</h2>
              <p>
                Mirror the provider configuration from your identity platform
                and keep cookie and redirect domains aligned with the hostname
                above.
              </p>
            </div>

            <div className="form-grid settings-form-grid">
              <label>
                OIDC issuer URL
                <input
                  value={oidcIssuerUrl}
                  onChange={(event) => setOidcIssuerUrl(event.target.value)}
                  placeholder="https://login.microsoftonline.com/<tenant>/v2.0"
                  disabled={loading || savingAuthSettings}
                />
              </label>
              <label>
                Identity claim to treat as email
                <input
                  value={oidcEmailClaim}
                  onChange={(event) => setOidcEmailClaim(event.target.value)}
                  placeholder="preferred_username"
                  disabled={loading || savingAuthSettings}
                />
              </label>
              <label>
                OAuth client ID
                <input
                  value={clientId}
                  onChange={(event) => setClientId(event.target.value)}
                  placeholder="client-id"
                  disabled={loading || savingAuthSettings}
                />
              </label>
              <label>
                OAuth client secret
                <input
                  type="password"
                  value={clientSecret}
                  onChange={(event) => setClientSecret(event.target.value)}
                  placeholder={
                    settings?.auth.clientSecretConfigured
                      ? "Saved already. Enter a new value only to rotate it."
                      : "client-secret"
                  }
                  disabled={loading || savingAuthSettings}
                />
              </label>
            </div>

            <label>
              Redirect URL
              <input
                value={redirectUrl}
                onChange={(event) => setRedirectUrl(event.target.value)}
                placeholder="https://clawject.example.com/oauth2/callback"
                disabled={loading || savingAuthSettings}
              />
            </label>
            <label>
              Allowed identity domains
              <textarea
                value={allowedEmailDomainsText}
                onChange={(event) =>
                  setAllowedEmailDomainsText(event.target.value)
                }
                placeholder={"example.com\ntenant.onmicrosoft.com"}
                disabled={loading || savingAuthSettings}
              />
            </label>
            <div className="form-grid settings-form-grid">
              <label>
                Cookie domains
                <textarea
                  value={cookieDomainsText}
                  onChange={(event) => setCookieDomainsText(event.target.value)}
                  placeholder={settings?.customDomain ?? "clawject.example.com"}
                  disabled={loading || savingAuthSettings}
                />
              </label>
              <label>
                Redirect whitelist domains
                <textarea
                  value={whitelistDomainsText}
                  onChange={(event) =>
                    setWhitelistDomainsText(event.target.value)
                  }
                  placeholder={settings?.customDomain ?? "clawject.example.com"}
                  disabled={loading || savingAuthSettings}
                />
              </label>
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={cookieSecure}
                onChange={(event) => setCookieSecure(event.target.checked)}
                disabled={loading || savingAuthSettings}
              />
              Require secure cookies
            </label>
            <div className="button-row">
              <button type="submit" disabled={loading || savingAuthSettings}>
                {savingAuthSettings
                  ? "Saving auth..."
                  : "Save Authentication Settings"}
              </button>
            </div>
          </form>

          <div className="stack">
            <article className="settings-info-card">
              <div className="panel-heading">
                <h3>Provider Notes</h3>
                <p>
                  Keep these values synchronized with your OIDC app registration
                  so callback and domain enforcement stay predictable.
                </p>
              </div>
              <div className="settings-kv-list">
                <div className="settings-kv-item">
                  <span>Client Secret</span>
                  <strong>
                    {settings?.auth.clientSecretConfigured
                      ? "Stored"
                      : "Missing"}
                  </strong>
                </div>
                <div className="settings-kv-item">
                  <span>Allowed Domains</span>
                  <strong>{allowedEmailDomains.length}</strong>
                </div>
                <div className="settings-kv-item">
                  <span>Cookie Domains</span>
                  <strong>{cookieDomains.length}</strong>
                </div>
                <div className="settings-kv-item">
                  <span>Secure Cookies</span>
                  <strong>{cookieSecure ? "Required" : "Optional"}</strong>
                </div>
              </div>
            </article>
          </div>
        </section>
      ) : (
        <section className="stack">
          <section className="panel settings-access-shell">
            <div className="panel-heading">
              <h2>Access Control</h2>
              <p>
                Owner-approved identities, reusable roles, and per-instance
                grants all live here. The layout below keeps the same settings
                rhythm while preserving the existing management tools.
              </p>
            </div>
          </section>
          <AccessManagementPanel instances={instances} />
        </section>
      )}

      {(error || actionError) && (
        <p className="error-banner">{actionError ?? error}</p>
      )}
    </>
  );
}
