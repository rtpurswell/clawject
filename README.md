# Clawject

Clawject is a control plane for running and managing multiple OpenClaw instances in Docker containers. It includes:

- A Node.js + Express API for container lifecycle, shared skill management, and managed storage operations
- A React frontend for operating those instances
- Docker Compose and Traefik config for local orchestration

## Project layout

- `apps/api`: Express API that talks to the Docker daemon and persists application state in SQLite
- `apps/web`: React frontend for operators
- `infra/traefik`: Traefik static and dynamic configuration

## Core capabilities in this scaffold

- Create, inspect, start, stop, restart, and delete managed OpenClaw containers
- Automatically provision a managed per-instance state volume and default container environment
- Persist instance metadata, shared skills, and skill assignments in a local SQLite database
- Manage a shared skill catalog and assign selected skills to specific instances

## Getting started

For a fresh local install and Docker deployment, run:

`npm run setup`

This installs npm dependencies, creates missing local env files, verifies Docker and Docker Compose, and starts the stack.

Manual setup is still available if you want each step separately:

1. Copy `apps/api/.env.example` to `apps/api/.env`
2. Copy `apps/web/.env.example` to `apps/web/.env`
3. Install dependencies with `npm install`
4. Start the stack with `npm run deploy`

On first load, Clawject exposes only the OAuth setup flow. The web UI will walk you through the OIDC issuer, client ID, client secret, callback URL, and allowed domains, then generate the proxy config and turn auth on. Once OAuth is configured, the full app is exposed behind sign-in.

The web app defaults to calling the API through the current host at `/api`. In local `npm run dev`, it still talks directly to `:4000`. Set `VITE_API_BASE_URL` only if you want to override that behavior.

For local app-only development:

1. Run `npm install`
2. Run `npm run dev`

## Notes

- The API expects access to the Docker socket at `/var/run/docker.sock`
- The stack expects requests to reach the API through Traefik so the auth middlewares can run; `npm run dev` against `:4000` bypasses that flow
- `oauth2-proxy` starts with the stack and waits for the API to generate `/app/data/oauth2-proxy.cfg` during the first-run setup flow
- Each new instance gets one managed Docker volume mounted at `/home/node`, and OpenClaw stores its data inside `/home/node/.openclaw`
- Brand-new managed instance volumes are seeded from the Docker volume `clawject-instance-template` before the container starts; its initial contents come from `apps/api/src/templates/managed-drive`, including `workspace/AGENTS.md`, `SOUL.md`, `TOOLS.md`, `IDENTITY.md`, and `USER.md`
- Each new instance also gets the shared Docker volume `clawject-shared-skills` mounted read-only at `/clawject/shared-skills`
- On boot, the API reconciles any existing `clawject.managed=true` containers from Docker back into SQLite so the dashboard can recover after redeploys
- `apps/api/.env` can include `DEPLOY_HOST` for the remote server IP or hostname and `CLAWJECT_SSH_PASSWORD` for optional non-interactive SSH authentication

## Deployment

For a local Docker deployment, run:

`npm run deploy`

For a full clean redeploy that wipes Clawject state first:

`npm run deploy:reset`

For remote deployment through SSH, run:

`npm run deploy:remote`

For a full clean remote redeploy:

`npm run deploy:remote:reset`

Defaults:

- Host: `apps/api/.env -> DEPLOY_HOST` (default `207.148.9.250`)
- User: `clawject`
- Remote app dir: `/home/clawject/clawject`

Traefik stores Let's Encrypt state in the Docker volume `clawject-traefik-acme`, so normal redeploys do not wipe the SSL certificate as long as that volume is not removed.
`--reset-all` does remove that volume, so it also clears the stored certificate state.

Override them with `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_PATH`, or `DEPLOY_RESET_ALL=true` if needed.
If `sshpass` is not installed locally, the script will use standard `ssh` authentication instead.
The remote deploy script prompts once at startup for the remote `sudo` password and reuses that value for privileged operations during the deploy.
For a non-root deploy user, the remote host should either already have Docker installed and accessible, or the user should have `sudo` rights for Docker installation and startup.
