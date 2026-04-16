import {
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";

import { AppFrame } from "./components/AppFrame";
import { AppDataProvider } from "./context/AppDataContext";
import { ContainerDetailPage } from "./pages/ContainerDetailPage";
import { ContainersPage } from "./pages/ContainersPage";
import { DashboardPage } from "./pages/DashboardPage";
import { DrivesPage } from "./pages/DrivesPage";
import { ImagesPage } from "./pages/ImagesPage";
import { LoginPage } from "./pages/LoginPage";
import { ShellPage } from "./pages/ShellPage";
import { SkillsPage } from "./pages/SkillsPage";
import { SetupPage } from "./pages/SetupPage";
import { SettingsPage } from "./pages/SettingsPage";

const rootRoute = createRootRoute({
  component: () => <AppDataProvider><AppFrame /></AppDataProvider>,
});

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: DashboardPage,
});

const containersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/containers",
  component: ContainersPage,
});

const drivesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/drives",
  component: DrivesPage,
});

const imagesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/images",
  component: ImagesPage,
});

const skillsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/skills",
  component: SkillsPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsPage,
});

const containerDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/containers/$instanceId",
  component: () => {
    const params = containerDetailRoute.useParams();
    return <ContainerDetailPage instanceId={params.instanceId} />;
  },
});

const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/shell/$instanceId",
  component: () => {
    const params = shellRoute.useParams();
    return <ShellPage instanceId={params.instanceId} />;
  },
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: SetupPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  setupRoute,
  dashboardRoute,
  containersRoute,
  containerDetailRoute,
  imagesRoute,
  drivesRoute,
  skillsRoute,
  settingsRoute,
  shellRoute,
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
