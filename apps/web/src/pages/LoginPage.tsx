import { useEffect, useMemo } from "react";

import { useAppData } from "../context/AppDataContext";

function getRedirectTarget() {
  if (typeof window === "undefined") {
    return "/";
  }

  const params = new URLSearchParams(window.location.search);
  const requested = params.get("rd");

  if (!requested) {
    return window.location.origin;
  }

  try {
    const candidate = new URL(requested, window.location.origin);

    if (candidate.origin !== window.location.origin) {
      return window.location.origin;
    }

    return candidate.toString();
  } catch {
    return window.location.origin;
  }
}

export function LoginPage() {
  const { setupRequired, loading } = useAppData();
  const redirectTarget = useMemo(() => getRedirectTarget(), []);

  useEffect(() => {
    if (loading || typeof window === "undefined") {
      return;
    }

    if (setupRequired) {
      window.location.replace("/setup");
      return;
    }

    const signInUrl = new URL("/oauth2/sign_in", window.location.origin);
    signInUrl.searchParams.set("rd", redirectTarget);
    window.location.replace(signInUrl.toString());
  }, [loading, redirectTarget, setupRequired]);

  return (
    <section className="setup-panel">
      <div className="setup-header">
        <p className="eyebrow">Clawject</p>
        <h1>Redirecting to sign in…</h1>
        <p>Taking you to your configured identity provider now.</p>
      </div>
    </section>
  );
}
