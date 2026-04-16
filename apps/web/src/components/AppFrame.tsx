import { Outlet } from "@tanstack/react-router";
import { useEffect, useSyncExternalStore } from "react";

import { getAuthRedirectInProgress, subscribeToAuthRedirect } from "../api/client";
import { useAppData } from "../context/AppDataContext";
import { AppSidebar } from "./AppSidebar";

export function AppFrame() {
  const { setupRequired, loading } = useAppData();
  const authRedirectInProgress = useSyncExternalStore(subscribeToAuthRedirect, getAuthRedirectInProgress, () => false);
  const pathname = typeof window === "undefined" ? "/" : window.location.pathname;
  const isSetupPath = pathname === "/setup";
  const isLoginPath = pathname === "/login";

  useEffect(() => {
    if (loading || authRedirectInProgress || typeof window === "undefined") {
      return;
    }

    if (setupRequired && !isSetupPath) {
      window.location.replace("/setup");
      return;
    }

    if (!setupRequired && isSetupPath) {
      window.location.replace("/");
      return;
    }

    if (isLoginPath && setupRequired) {
      window.location.replace("/setup");
      return;
    }

    if (!setupRequired && pathname === "/login" && typeof window !== "undefined") {
      const hasOauthCookie = document.cookie.includes("_oauth2_proxy=");

      if (hasOauthCookie) {
        window.location.replace("/");
      }
    }
  }, [authRedirectInProgress, isLoginPath, isSetupPath, loading, pathname, setupRequired]);

  if (isSetupPath || isLoginPath) {
    return (
      <main className="setup-shell">
        <section className="setup-shell-inner">
          <Outlet />
        </section>
      </main>
    );
  }

  if (loading || authRedirectInProgress) {
    return (
      <main className="setup-shell">
        <section className="setup-shell-inner">
          <div className="setup-panel">
            <div className="setup-header">
              <p className="eyebrow">Clawject</p>
              <h1>Signing in. Please Wait.....</h1>
              <p>{authRedirectInProgress ? "Taking you to sign in before loading the dashboard." : "Checking your session and preparing the dashboard."}</p>
            </div>
          </div>
        </section>
      </main>
    );
  }

  if (setupRequired) {
    return (
      <main className="setup-shell">
        <section className="setup-shell-inner">
          <div className="setup-panel">
            <div className="setup-header">
              <p className="eyebrow">Redirecting</p>
              <h1>Opening the setup flow.</h1>
            </div>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="app-frame">
      <AppSidebar />
      <section className="app-content">
        <div className="app-content-inner">
          <Outlet />
        </div>
      </section>
    </main>
  );
}
