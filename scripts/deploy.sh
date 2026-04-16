#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RESET_ALL="false"

print_usage() {
  cat <<'EOF'
Usage: ./scripts/deploy.sh [--reset-all] [--help]

Deploy the full Clawject stack on this machine with Docker Compose.

Options:
  --reset-all  Remove local Clawject deployment state before redeploying. This wipes:
               - apps/api/data
               - all Clawject-managed containers
               - all Docker volumes named clawject-*
               - the Clawject Docker network
  --help       Show this help text
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --reset-all)
      RESET_ALL="true"
      ;;
    --help|-h)
      print_usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1"
      print_usage
      exit 1
      ;;
  esac
  shift
done

cd "$ROOT_DIR"

SUDO_CMD=()
if [[ "$(id -u)" -ne 0 ]]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO_CMD=(sudo)
  else
    echo "Docker is missing or inaccessible, and sudo is not installed."
    echo "Run this script as root or install sudo, then try again."
    exit 1
  fi
fi

run_as_root() {
  if [[ "${#SUDO_CMD[@]}" -eq 0 ]]; then
    "$@"
    return
  fi

  "${SUDO_CMD[@]}" "$@"
}

start_docker_service() {
  if command -v systemctl >/dev/null 2>&1; then
    run_as_root systemctl enable --now docker
  elif command -v service >/dev/null 2>&1; then
    run_as_root service docker start
  fi
}

configure_docker_apt_repo() {
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "Automatic Docker installation only supports apt-based systems."
    exit 1
  fi

  export DEBIAN_FRONTEND=noninteractive
  run_as_root rm -f /etc/apt/sources.list.d/docker.list
  run_as_root apt-get update
  run_as_root apt-get install -y ca-certificates curl gnupg
  run_as_root install -m 0755 -d /etc/apt/keyrings

  # shellcheck disable=SC1091
  . /etc/os-release
  local distro_id="${ID:-}"
  local distro_like="${ID_LIKE:-}"
  local docker_repo_id=""
  local docker_repo_codename="${VERSION_CODENAME:-${UBUNTU_CODENAME:-}}"

  case "$distro_id" in
    ubuntu|debian)
      docker_repo_id="$distro_id"
      ;;
    *)
      if [[ "$distro_like" == *"ubuntu"* ]]; then
        docker_repo_id="ubuntu"
        docker_repo_codename="${UBUNTU_CODENAME:-$docker_repo_codename}"
      elif [[ "$distro_like" == *"debian"* ]]; then
        docker_repo_id="debian"
      fi
      ;;
  esac

  if [[ -z "$docker_repo_id" || -z "$docker_repo_codename" ]]; then
    echo "Could not determine the OS codename needed for Docker's apt repository."
    echo "Automatic install supports Debian, Ubuntu, and close derivatives."
    exit 1
  fi

  curl -fsSL "https://download.docker.com/linux/$docker_repo_id/gpg" -o /tmp/clawject-docker.gpg.asc
  run_as_root gpg --batch --yes --dearmor -o /etc/apt/keyrings/docker.gpg /tmp/clawject-docker.gpg.asc
  rm -f /tmp/clawject-docker.gpg.asc
  run_as_root chmod a+r /etc/apt/keyrings/docker.gpg

  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/%s %s stable\n' \
    "$(dpkg --print-architecture)" \
    "$docker_repo_id" \
    "$docker_repo_codename" > /tmp/clawject-docker.list

  run_as_root install -m 0644 /tmp/clawject-docker.list /etc/apt/sources.list.d/docker.list
  rm -f /tmp/clawject-docker.list
  run_as_root apt-get update
}

install_docker() {
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "Docker is missing and automatic installation only supports apt-based systems."
    echo "Install Docker Engine and the Docker Compose plugin, then run this script again."
    exit 1
  fi

  echo "Docker is missing. Installing Docker Engine and the Compose plugin..."
  configure_docker_apt_repo
  run_as_root apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

  start_docker_service

  hash -r
}

install_docker_compose_plugin() {
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "Docker Compose is missing and automatic installation only supports apt-based systems."
    echo "Install the Docker Compose plugin, then run this script again."
    exit 1
  fi

  echo "Docker Compose plugin is missing. Installing docker-compose-plugin..."
  export DEBIAN_FRONTEND=noninteractive
  configure_docker_apt_repo
  run_as_root apt-get install -y docker-compose-plugin
}

if ! command -v docker >/dev/null 2>&1; then
  install_docker
fi

DOCKER_CMD=(docker)
if ! docker info >/dev/null 2>&1; then
  start_docker_service || true
fi

if ! docker info >/dev/null 2>&1; then
  if [[ "${#SUDO_CMD[@]}" -gt 0 ]] && sudo docker info >/dev/null 2>&1; then
    DOCKER_CMD=("${SUDO_CMD[@]}" docker)
  else
    echo "Docker is installed, but this user cannot access the Docker daemon."
    echo "Start Docker or add this user to the docker group, then run this script again."
    exit 1
  fi
fi

run_docker() {
  "${DOCKER_CMD[@]}" "$@"
}

if ! run_docker compose version >/dev/null 2>&1; then
  install_docker_compose_plugin
fi

if ! run_docker compose version >/dev/null 2>&1; then
  echo "Docker Compose plugin is still unavailable after installation."
  exit 1
fi

ensure_env_files() {
  if [[ ! -f "$ROOT_DIR/apps/api/.env" ]]; then
    cat > "$ROOT_DIR/apps/api/.env" <<'EOF'
PORT=4000
DATA_DIR=/app/data
DOCKER_SOCKET_PATH=/var/run/docker.sock
DEFAULT_OPENCLAW_IMAGE=ghcr.io/openclaw/openclaw:latest
OPENAI_CODEX_CLIENT_ID=app_EMoamEEZ73f0CkXaXp7hrann
OPENAI_CODEX_AUTH_BASE_URL=https://auth.openai.com/oauth/authorize
OPENAI_CODEX_TOKEN_URL=https://auth.openai.com/oauth/token
OPENAI_CODEX_USERINFO_URL=https://auth0.openai.com/userinfo
DEFAULT_OPENCLAW_DASHBOARD_PORT=3000
MANAGED_NETWORK=clawject
MANAGED_DRIVE_TEMPLATE_VOLUME=clawject-instance-template
OAUTH2_PROXY_IMAGE=quay.io/oauth2-proxy/oauth2-proxy:v7.6.0
OAUTH2_PROXY_CONFIG_PATH=/app/data/oauth2-proxy.cfg
TRAEFIK_PROXY_SHARED_SECRET=change-me-to-a-long-random-secret
TRAEFIK_DYNAMIC_CONFIG_PATH=/etc/traefik/dynamic/openclaw-routes.yml
EOF
    echo "Created apps/api/.env with local Docker defaults."
  fi

  if ! grep -q '^TRAEFIK_PROXY_SHARED_SECRET=' "$ROOT_DIR/apps/api/.env"; then
    printf '\nTRAEFIK_PROXY_SHARED_SECRET=%s\n' "$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 48)" >> "$ROOT_DIR/apps/api/.env"
    echo "Added TRAEFIK_PROXY_SHARED_SECRET to apps/api/.env."
  fi

  if [[ ! -f "$ROOT_DIR/apps/web/.env" ]]; then
    cat > "$ROOT_DIR/apps/web/.env" <<'EOF'
VITE_API_BASE_URL=
EOF
    echo "Created apps/web/.env with local Docker defaults."
  fi
}

reset_local_state() {
  local container_ids volume_names

  echo "Resetting local Clawject deployment state..."

  run_docker compose down --remove-orphans --volumes --rmi local || true

  container_ids="$(run_docker ps -aq --filter label=clawject.managed=true)"
  if [[ -n "$container_ids" ]]; then
    # shellcheck disable=SC2086
    run_docker rm -f $container_ids
  fi

  volume_names="$(run_docker volume ls --format '{{.Name}}' | grep '^clawject-' || true)"
  if [[ -n "$volume_names" ]]; then
    while IFS= read -r volume_name; do
      [[ -n "$volume_name" ]] || continue
      run_docker volume rm -f "$volume_name" || true
    done <<< "$volume_names"
  fi

  run_docker network rm clawject || true
  rm -rf "$ROOT_DIR/apps/api/data"
}

ensure_docker_resources() {
  mkdir -p "$ROOT_DIR/apps/api/data"
  mkdir -p "$ROOT_DIR/infra/traefik/dynamic"

  if ! run_docker network inspect clawject >/dev/null 2>&1; then
    run_docker network create clawject >/dev/null
  fi

  if ! run_docker volume inspect clawject-traefik-acme >/dev/null 2>&1; then
    run_docker volume create clawject-traefik-acme >/dev/null
  fi

  run_docker run --rm \
    -v clawject-traefik-acme:/acme \
    alpine sh -c 'touch /acme/acme.json && chmod 600 /acme/acme.json'
}

get_setup_token() {
  local token_file="$ROOT_DIR/apps/api/data/bootstrap-token.txt"

  if [[ -f "$token_file" ]]; then
    tr -d '\r\n' < "$token_file"
  fi
}

get_server_setup_host() {
  local configured_host=""
  local env_file="$ROOT_DIR/apps/api/.env"

  if [[ -f "$env_file" ]]; then
    configured_host="$(grep -E '^DEPLOY_HOST=' "$env_file" | tail -n 1 | cut -d= -f2- || true)"
  fi

  if [[ -n "$configured_host" ]]; then
    printf '%s\n' "$configured_host"
    return
  fi

  local detected_host=""
  detected_host="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"

  if [[ -n "$detected_host" ]]; then
    printf '%s\n' "$detected_host"
    return
  fi

  printf '%s\n' "localhost"
}

ensure_env_files

if [[ "$RESET_ALL" == "true" ]]; then
  reset_local_state
fi

ensure_docker_resources

echo "Building and starting the local Clawject stack..."
run_docker compose up -d --build

SETUP_TOKEN="$(get_setup_token)"
SETUP_HOST="$(get_server_setup_host)"

echo "Local deployment complete."
echo "Open http://localhost to use Clawject."
if [[ -n "$SETUP_TOKEN" ]]; then
  echo "Setup URL: http://$SETUP_HOST/setup?setupToken=$SETUP_TOKEN"
else
  echo "Setup URL: http://$SETUP_HOST/setup"
fi
