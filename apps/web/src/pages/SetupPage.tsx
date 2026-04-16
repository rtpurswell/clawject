import { FormEvent, useEffect, useMemo, useState } from "react";

import { useAppData } from "../context/AppDataContext";

function parseList(value: string) {
  return [...new Set(
    value
      .split(/[\n,]+/)
      .map((entry) => entry.trim())
      .filter(Boolean),
  )];
}

function buildDefaultRedirectUrl(hostname?: string | null) {
  if (hostname) {
    return `https://${hostname}/oauth2/callback`;
  }

  if (typeof window === "undefined") {
    return "";
  }

  return new URL("/oauth2/callback", window.location.origin).toString();
}

function readSetupTokenFromUrl() {
  if (typeof window === "undefined") {
    return "";
  }

  return new URLSearchParams(window.location.search).get("setupToken")?.trim() ?? "";
}

export function SetupPage() {
  const {
    settings,
    loading,
    error,
    actionError,
    submittingAuthSetup,
    configureOauthSetup,
  } = useAppData();
  const setupTokenFromUrl = useMemo(() => readSetupTokenFromUrl(), []);

  const [customDomain, setCustomDomain] = useState(settings?.customDomain ?? "");
  const [setupToken, setSetupToken] = useState(setupTokenFromUrl);
  const [oidcIssuerUrl, setOidcIssuerUrl] = useState(settings?.auth.oidcIssuerUrl ?? "");
  const [oidcEmailClaim, setOidcEmailClaim] = useState(settings?.auth.oidcEmailClaim ?? "email");
  const [clientId, setClientId] = useState(settings?.auth.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUrl, setRedirectUrl] = useState(settings?.auth.redirectUrl ?? buildDefaultRedirectUrl(settings?.customDomain));
  const [allowedEmailDomainsText, setAllowedEmailDomainsText] = useState((settings?.auth.allowedEmailDomains ?? []).join("\n"));
  const [cookieDomainsText, setCookieDomainsText] = useState((settings?.auth.cookieDomains ?? []).join("\n"));
  const [whitelistDomainsText, setWhitelistDomainsText] = useState((settings?.auth.whitelistDomains ?? []).join("\n"));
  const [cookieSecure, setCookieSecure] = useState(settings?.auth.cookieSecure ?? true);

  useEffect(() => {
    setCustomDomain(settings?.customDomain ?? "");
    setOidcIssuerUrl(settings?.auth.oidcIssuerUrl ?? "");
    setOidcEmailClaim(settings?.auth.oidcEmailClaim ?? "email");
    setClientId(settings?.auth.clientId ?? "");
    setRedirectUrl(settings?.auth.redirectUrl ?? buildDefaultRedirectUrl(settings?.customDomain));
    setAllowedEmailDomainsText((settings?.auth.allowedEmailDomains ?? []).join("\n"));
    setCookieDomainsText((settings?.auth.cookieDomains ?? []).join("\n"));
    setWhitelistDomainsText((settings?.auth.whitelistDomains ?? []).join("\n"));
    setCookieSecure(settings?.auth.cookieSecure ?? true);
  }, [
    settings?.auth.allowedEmailDomains,
    settings?.auth.clientId,
    settings?.auth.cookieDomains,
    settings?.auth.cookieSecure,
    settings?.auth.oidcEmailClaim,
    settings?.auth.oidcIssuerUrl,
    settings?.auth.redirectUrl,
    settings?.auth.whitelistDomains,
    settings?.customDomain,
  ]);

  useEffect(() => {
    if (customDomain.trim() && !settings?.auth.redirectUrl) {
      setRedirectUrl(buildDefaultRedirectUrl(customDomain.trim()));
    }
  }, [customDomain, settings?.auth.redirectUrl]);

  const allowedEmailDomains = useMemo(() => parseList(allowedEmailDomainsText), [allowedEmailDomainsText]);
  const cookieDomains = useMemo(() => parseList(cookieDomainsText), [cookieDomainsText]);
  const whitelistDomains = useMemo(() => parseList(whitelistDomainsText), [whitelistDomainsText]);
  const submitting = submittingAuthSetup;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    try {
      await configureOauthSetup({
        provider: "oidc",
        customDomain: customDomain.trim(),
        setupToken: setupToken.trim(),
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

      const signInUrl = new URL("/oauth2/sign_in", window.location.origin);
      signInUrl.searchParams.set("rd", window.location.origin);
      window.location.assign(signInUrl.toString());
    } catch {
      // The shared app context already surfaces the error banner.
    }
  }

  return (
    <section className="setup-panel">
      <div className="setup-header">
        <p className="eyebrow">First-Time Setup</p>
        <h1>Connect your identity provider before opening the dashboard.</h1>
        <p>
          This one-time flow stores the OAuth configuration in Clawject, writes the `oauth2-proxy` config,
          and then turns on sign-in protection for the dashboard, API, and shell access.
        </p>
      </div>

      <form className="setup-form" onSubmit={handleSubmit}>
        <label>
          One-time setup token
          <input
            value={setupToken}
            onChange={(event) => setSetupToken(event.target.value)}
            placeholder="Paste the setup token from the server"
            disabled={loading || submitting}
          />
        </label>

        <label>
          Public hostname
          <input
            value={customDomain}
            onChange={(event) => setCustomDomain(event.target.value)}
            placeholder="clawject.example.com"
            disabled={loading || submitting}
          />
        </label>

        <label>
          OIDC issuer URL
          <input
            value={oidcIssuerUrl}
            onChange={(event) => setOidcIssuerUrl(event.target.value)}
            placeholder="https://accounts.google.com"
            disabled={loading || submitting}
          />
        </label>

        <label>
          Identity claim to treat as email
          <input
            value={oidcEmailClaim}
            onChange={(event) => setOidcEmailClaim(event.target.value)}
            placeholder="email"
            disabled={loading || submitting}
          />
        </label>

        <label>
          OAuth client ID
          <input
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            placeholder="client-id"
            disabled={loading || submitting}
          />
        </label>

        <label>
          OAuth client secret
          <input
            type="password"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
            placeholder={settings?.auth.clientSecretConfigured ? "Saved already. Enter a new value only to rotate it." : "client-secret"}
            disabled={loading || submitting}
          />
        </label>

        <label>
          Redirect URL
          <input
            value={redirectUrl}
            onChange={(event) => setRedirectUrl(event.target.value)}
            placeholder="https://clawject.example.com/oauth2/callback"
            disabled={loading || submitting}
          />
        </label>

        <label>
          Allowed email domains
          <textarea
            value={allowedEmailDomainsText}
            onChange={(event) => setAllowedEmailDomainsText(event.target.value)}
            placeholder={"example.com\ncontractors.example.com"}
            disabled={loading || submitting}
          />
        </label>

        <label>
          Cookie domains
          <textarea
            value={cookieDomainsText}
            onChange={(event) => setCookieDomainsText(event.target.value)}
            placeholder={customDomain.trim() ? customDomain.trim() : "clawject.example.com"}
            disabled={loading || submitting}
          />
        </label>

        <label>
          Redirect whitelist domains
          <textarea
            value={whitelistDomainsText}
            onChange={(event) => setWhitelistDomainsText(event.target.value)}
            placeholder={customDomain.trim() ? customDomain.trim() : "clawject.example.com"}
            disabled={loading || submitting}
          />
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={cookieSecure}
            onChange={(event) => setCookieSecure(event.target.checked)}
            disabled={loading || submitting}
          />
          Require secure cookies
        </label>

        <div className="settings-callout">
          <strong>What happens after save</strong>
          <p>The API writes a fresh `oauth2-proxy` config file, restarts the proxy container, refreshes Traefik routes, and then sends you into the sign-in flow.</p>
          <p>Use the same hostname here that you registered in your identity provider for the callback URL.</p>
          <p>{setupTokenFromUrl ? "This page was opened with the one-time setup token already filled in." : "Get the one-time setup token from the server or use the setup URL printed by the deploy script."}</p>
        </div>

        {(error || actionError) ? <p className="error-banner">{actionError ?? error}</p> : null}

        <div className="button-row">
          <button type="submit" disabled={loading || submitting}>
            {submitting ? "Saving setup..." : "Save and enable sign-in"}
          </button>
        </div>
      </form>
    </section>
  );
}
