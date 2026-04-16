import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { useAppData } from "../context/AppDataContext";

const navItems = [
  {
    to: "/",
    label: "Dashboard",
    icon: (
      <path
        d="M4 4h7v7H4zm9 0h7v4h-7zm0 6h7v10h-7zM4 13h7v7H4z"
        fill="currentColor"
      />
    ),
  },
  {
    to: "/containers",
    label: "Containers",
    icon: (
      <path
        d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5zm8 1.8 4.9-2.7L12 4 7.1 6.6zM6 8.3v6.9l5 2.8v-6.9zm7 9.7 5-2.8V8.3l-5 2.8z"
        fill="currentColor"
      />
    ),
  },
  {
    to: "/images",
    label: "Images",
    icon: (
      <path
        d="M5 6.5A1.5 1.5 0 0 1 6.5 5h11A1.5 1.5 0 0 1 19 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 17.5zm2 10.5h10l-3.1-4.1-2.4 2.8-1.8-2.2zm2.5-7.2a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6"
        fill="currentColor"
      />
    ),
  },
  {
    to: "/skills",
    label: "Skills",
    icon: (
      <path
        d="m12 3 2.2 4.6L19 8.3l-3.5 3.4.8 4.8-4.3-2.3-4.3 2.3.8-4.8L5 8.3l4.8-.7z"
        fill="currentColor"
      />
    ),
  },
  {
    to: "/drives",
    label: "Drives",
    icon: (
      <path
        d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5zm3 1.5h10m-10 4h10m-10 4h6"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.8"
      />
    ),
  },
  {
    to: "/settings",
    label: "Settings",
    icon: (
      <path
        d="m12 4 1.2 1.9 2.2-.1.7 2.1 2 .9-.8 2 1.4 1.7-1.4 1.7.8 2-2 .9-.7 2.1-2.2-.1L12 20l-1.2-1.9-2.2.1-.7-2.1-2-.9.8-2L4.3 12l1.4-1.7-.8-2 2-.9.7-2.1 2.2.1zm0 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6"
        fill="currentColor"
      />
    ),
  },
] as const;

function SidebarIcon({ children }: { children: ReactNode }) {
  return (
    <span className="sidebar-link-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="h-5 w-5 fill-current">
        {children}
      </svg>
    </span>
  );
}

export function AppSidebar() {
  const { currentUser } = useAppData();
  const canCreateInstances = currentUser?.effectiveGlobalPermissions.includes("instances.create") ?? false;
  const userLabel = currentUser?.user.displayName || currentUser?.user.email || "Signed in";

  return (
    <aside className="app-sidebar">
      <div className="sidebar-brand">
        <div className="sidebar-brand-mark">CJ</div>
        <div>
          <h1>Clawject</h1>
        </div>
      </div>
      <nav className="sidebar-nav">
        {navItems.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            className="sidebar-link"
            activeProps={{ className: "sidebar-link active" }}
          >
            <SidebarIcon>{item.icon}</SidebarIcon>
            <span className="sidebar-link-copy">
              <strong>{item.label}</strong>
            </span>
          </Link>
        ))}
      </nav>
      <div className="sidebar-footer">
        <div className="sidebar-footer-user">
          <div className="sidebar-footer-avatar">AR</div>
          <div>
            <p>{userLabel}</p>
          </div>
        </div>
        {canCreateInstances ? (
          <Link to="/containers" className="button-link sidebar-footer-action">
            Deploy Instance
          </Link>
        ) : null}
      </div>
    </aside>
  );
}
