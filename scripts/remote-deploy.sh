#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/apps/api/.env}"
RESET_ALL="${RESET_ALL:-}"

print_usage() {
  cat <<'EOF'
Usage: ./scripts/deploy.sh [--reset-all] [--help]

Options:
  --reset-all  Remove Clawject deployment state before redeploying. This wipes:
               - apps/api/data on the remote host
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

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

RESET_ALL="${RESET_ALL:-${DEPLOY_RESET_ALL:-false}}"

DEPLOY_HOST="${DEPLOY_HOST:-207.148.9.250}"
DEPLOY_USER="${DEPLOY_USER:-clawject}"
DEPLOY_PATH="${DEPLOY_PATH:-/home/$DEPLOY_USER/clawject}"
SSH_PASSWORD="${CLAWJECT_SSH_PASSWORD:-}"
GRANT_DOCKER_VOLUME_ACCESS="${GRANT_DOCKER_VOLUME_ACCESS:-true}"
REMOTE_SUDO_PASSWORD=""

if ! command -v tar >/dev/null 2>&1; then
  echo "tar is required locally to package the app for deployment."
  exit 1
fi

if [[ "$RESET_ALL" == "true" ]]; then
  echo "Full deployment reset requested; remote Clawject state will be removed before redeploy."
fi

SSH_OPTS=(
  -o StrictHostKeyChecking=no
  -o UserKnownHostsFile=/dev/null
)

REMOTE_TARGET="$DEPLOY_USER@$DEPLOY_HOST"
ASKPASS_SCRIPT=""

if command -v sshpass >/dev/null 2>&1 && [[ -n "$SSH_PASSWORD" ]]; then
  SSH_MODE="sshpass"
  echo "Using sshpass for non-interactive SSH authentication."
elif [[ -n "$SSH_PASSWORD" ]] && command -v setsid >/dev/null 2>&1; then
  SSH_MODE="askpass"
  ASKPASS_SCRIPT="$(mktemp)"
  chmod 700 "$ASKPASS_SCRIPT"
  cat > "$ASKPASS_SCRIPT" <<EOF
#!/usr/bin/env sh
printf '%s\n' '$SSH_PASSWORD'
EOF
  echo "Using SSH_ASKPASS for non-interactive SSH authentication."
else
  SSH_MODE="interactive"
  echo "sshpass not available or CLAWJECT_SSH_PASSWORD not set. Falling back to standard ssh authentication."
fi

cleanup() {
  if [[ -n "$ASKPASS_SCRIPT" && -f "$ASKPASS_SCRIPT" ]]; then
    rm -f "$ASKPASS_SCRIPT"
  fi
}

trap cleanup EXIT

prompt_for_sudo_password() {
  local prompt_target="/dev/tty"

  if [[ ! -r "$prompt_target" ]]; then
    echo "Unable to prompt for the remote sudo password because /dev/tty is unavailable."
    exit 1
  fi

  read -r -s -p "Remote sudo password (leave blank if not needed): " REMOTE_SUDO_PASSWORD <"$prompt_target"
  printf '\n' >"$prompt_target"
}

run_ssh() {
  if [[ "$SSH_MODE" == "sshpass" ]]; then
    sshpass -p "$SSH_PASSWORD" ssh "${SSH_OPTS[@]}" "$@"
    return
  fi

  if [[ "$SSH_MODE" == "askpass" ]]; then
    DISPLAY=dummy SSH_ASKPASS="$ASKPASS_SCRIPT" SSH_ASKPASS_REQUIRE=force setsid -w ssh "${SSH_OPTS[@]}" "$@"
    return
  fi

  ssh "${SSH_OPTS[@]}" "$@"
}

prompt_for_sudo_password

echo "Preparing remote host $REMOTE_TARGET..."
run_ssh "$REMOTE_TARGET" "$(printf "DEPLOY_PATH=%q RESET_ALL=%q REMOTE_SUDO_PASSWORD=%q bash -s" "$DEPLOY_PATH" "$RESET_ALL" "$REMOTE_SUDO_PASSWORD")" <<'EOF'
set -euo pipefail

DEPLOY_PATH="${DEPLOY_PATH:?}"
PERSISTENT_DATA_DIR="$DEPLOY_PATH/apps/api/data"
RESET_ALL="${RESET_ALL:-false}"
REMOTE_SUDO_PASSWORD="${REMOTE_SUDO_PASSWORD:-}"

SUDO=""
if command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

run_sudo() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
    return
  fi

  if [[ -z "$SUDO" ]]; then
    echo "sudo is required for this operation, but it is not installed on the remote host."
    exit 1
  fi

  if [[ -n "$REMOTE_SUDO_PASSWORD" ]]; then
    printf '%s\n' "$REMOTE_SUDO_PASSWORD" | sudo -S -p '' "$@"
  else
    sudo "$@"
  fi
}

run_privileged_rm_rf() {
  local target="$1"

  if rm -rf "$target" 2>/dev/null; then
    return
  fi

  if [[ "$(id -u)" -eq 0 ]]; then
    rm -rf "$target"
    return
  fi

  if [[ -n "$SUDO" ]]; then
    run_sudo rm -rf "$target"
    return
  fi

  echo "Unable to remove $target and sudo is not available on the remote host."
  exit 1
}

mkdir -p "$DEPLOY_PATH"

if [[ "$RESET_ALL" == "true" ]]; then
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    run_privileged_rm_rf "$path"
  done < <(find "$DEPLOY_PATH" -mindepth 1 -maxdepth 1 -print)
else
  mkdir -p "$PERSISTENT_DATA_DIR"

  find "$DEPLOY_PATH" -mindepth 1 -maxdepth 1 \
    ! -name apps \
    -exec rm -rf {} +

  mkdir -p "$DEPLOY_PATH/apps"
  find "$DEPLOY_PATH/apps" -mindepth 1 -maxdepth 1 \
    ! -name api \
    -exec rm -rf {} +

  mkdir -p "$DEPLOY_PATH/apps/api"
  find "$DEPLOY_PATH/apps/api" -mindepth 1 -maxdepth 1 \
    ! -name data \
    -exec rm -rf {} +
fi

mkdir -p "$PERSISTENT_DATA_DIR"
EOF

echo "Syncing project to $REMOTE_TARGET:$DEPLOY_PATH..."
tar \
  --exclude=node_modules \
  --exclude=.git \
  --exclude=apps/api/data \
  --exclude=apps/api/dist \
  --exclude=apps/web/dist \
  --exclude=apps/web/tsconfig.tsbuildinfo \
  -czf - \
  -C "$ROOT_DIR" . | \
run_ssh "$REMOTE_TARGET" "tar -xzf - -C '$DEPLOY_PATH'"

echo "Installing dependencies and starting services..."
run_ssh "$REMOTE_TARGET" "$(printf "DEPLOY_PATH=%q REMOTE_SUDO_PASSWORD=%q GRANT_DOCKER_VOLUME_ACCESS=%q RESET_ALL=%q bash -s" "$DEPLOY_PATH" "$REMOTE_SUDO_PASSWORD" "$GRANT_DOCKER_VOLUME_ACCESS" "$RESET_ALL")" <<'EOF'
set -euo pipefail

DEPLOY_PATH="${DEPLOY_PATH:-/home/clawject/clawject}"
REMOTE_SUDO_PASSWORD="${REMOTE_SUDO_PASSWORD:-}"
TMP_DOCKER_GPG="${TMP_DOCKER_GPG:-/tmp/clawject-docker.gpg.asc}"
GRANT_DOCKER_VOLUME_ACCESS="${GRANT_DOCKER_VOLUME_ACCESS:-true}"
RESET_ALL="${RESET_ALL:-false}"
cd "$DEPLOY_PATH"

SUDO=""
if command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

run_sudo() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
    return
  fi

  if [[ -z "$SUDO" ]]; then
    echo "sudo is required for this operation, but it is not installed on the remote host."
    exit 1
  fi

  if [[ -n "$REMOTE_SUDO_PASSWORD" ]]; then
    printf '%s\n' "$REMOTE_SUDO_PASSWORD" | sudo -S -p '' "$@"
  else
    sudo "$@"
  fi
}

if ! command -v docker >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    if [[ -z "$SUDO" ]] && [[ "$(id -u)" -ne 0 ]]; then
      echo "Docker is missing and this user cannot install it without sudo."
      echo "Install Docker manually or grant sudo access to the deploy user."
      exit 1
    fi
    export DEBIAN_FRONTEND=noninteractive
    run_sudo rm -f /etc/apt/sources.list.d/docker.list
    run_sudo apt-get update
    run_sudo apt-get install -y acl ca-certificates curl gnupg
    run_sudo install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o "$TMP_DOCKER_GPG"
    run_sudo gpg --batch --yes --dearmor -o /etc/apt/keyrings/docker.gpg "$TMP_DOCKER_GPG"
    rm -f "$TMP_DOCKER_GPG"
    run_sudo chmod a+r /etc/apt/keyrings/docker.gpg
    . /etc/os-release
    DOCKER_APT_LINE="deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/${ID} ${VERSION_CODENAME} stable"
    printf '%s\n' "$DOCKER_APT_LINE" > /tmp/clawject-docker.list
    run_sudo install -m 0644 /tmp/clawject-docker.list /etc/apt/sources.list.d/docker.list
    rm -f /tmp/clawject-docker.list
    run_sudo apt-get update
    run_sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    run_sudo systemctl enable --now docker
  else
    echo "Docker is missing and automatic install only supports apt-based systems."
    exit 1
  fi
fi

DOCKER_CMD=(docker)
if ! docker info >/dev/null 2>&1; then
  if [[ -n "$SUDO" ]]; then
    DOCKER_CMD=(sudo -S -p '' docker)
  else
    echo "Docker is installed but this user cannot access the Docker daemon."
    echo "Add the deploy user to the docker group or allow sudo for Docker commands."
    exit 1
  fi
fi

run_docker() {
  if [[ "${DOCKER_CMD[*]}" == "docker" ]]; then
    docker "$@"
    return
  fi

  if [[ -z "$REMOTE_SUDO_PASSWORD" ]]; then
    sudo docker "$@"
    return
  fi

  printf '%s\n' "$REMOTE_SUDO_PASSWORD" | "${DOCKER_CMD[@]}" "$@"
}

reset_remote_state() {
  local container_ids volume_names

  echo "Resetting remote Clawject deployment state..."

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
  rm -rf "$DEPLOY_PATH/apps/api/data"
  mkdir -p "$DEPLOY_PATH/apps/api/data"
}

if [[ "$RESET_ALL" == "true" ]]; then
  reset_remote_state
fi

if [[ -f "$DEPLOY_PATH/apps/api/.env" ]] && ! grep -q '^TRAEFIK_PROXY_SHARED_SECRET=' "$DEPLOY_PATH/apps/api/.env"; then
  printf '\nTRAEFIK_PROXY_SHARED_SECRET=%s\n' "$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 48)" >> "$DEPLOY_PATH/apps/api/.env"
fi

if ! run_docker network inspect clawject >/dev/null 2>&1; then
  run_docker network create clawject || true
fi

if ! run_docker volume inspect clawject-traefik-acme >/dev/null 2>&1; then
  run_docker volume create clawject-traefik-acme >/dev/null
fi

run_docker run --rm \
  -v clawject-traefik-acme:/acme \
  alpine sh -c 'touch /acme/acme.json && chmod 600 /acme/acme.json'

if [[ "$GRANT_DOCKER_VOLUME_ACCESS" == "true" ]]; then
  if command -v apt-get >/dev/null 2>&1 && ! command -v setfacl >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    run_sudo apt-get update
    run_sudo apt-get install -y acl
  fi

  if command -v setfacl >/dev/null 2>&1; then
    run_sudo install -d -m 0755 /var/lib/docker/volumes
    run_sudo setfacl -m "u:${USER}:rx" /var/lib/docker
    run_sudo setfacl -m "u:${USER}:r-x" /var/lib/docker/volumes
    run_sudo setfacl -d -m "u:${USER}:r-x" /var/lib/docker/volumes
    run_sudo find /var/lib/docker/volumes -mindepth 1 -maxdepth 1 -type d -exec setfacl -m "u:${USER}:r-x" {} \;
    run_sudo find /var/lib/docker/volumes -type d -path '*/_data' ! -path '/var/lib/docker/volumes/clawject-traefik-acme/_data' -exec setfacl -R -m "u:${USER}:rwx" {} \;
    run_sudo find /var/lib/docker/volumes -type f -path '*/_data/*' ! -path '/var/lib/docker/volumes/clawject-traefik-acme/_data/*' -exec setfacl -m "u:${USER}:rw-" {} \;
    run_sudo find /var/lib/docker/volumes -type d -path '*/_data/*' ! -path '/var/lib/docker/volumes/clawject-traefik-acme/_data/*' -exec setfacl -m "u:${USER}:rwx" {} \;
    run_sudo find /var/lib/docker/volumes -type d -path '*/_data' ! -path '/var/lib/docker/volumes/clawject-traefik-acme/_data' -exec setfacl -d -m "u:${USER}:rwx" {} \;
    run_sudo find /var/lib/docker/volumes -type d -path '*/_data/*' ! -path '/var/lib/docker/volumes/clawject-traefik-acme/_data/*' -exec setfacl -d -m "u:${USER}:rwx" {} \;
  else
    echo "setfacl is not installed; skipping automatic Docker volume filesystem access setup."
  fi
fi

run_docker run --rm \
  -v clawject-traefik-acme:/acme \
  alpine sh -c 'setfacl -b /acme /acme/acme.json 2>/dev/null || true; touch /acme/acme.json && chmod 600 /acme/acme.json'

run_docker compose down || true
run_docker compose up -d --build
EOF

SETUP_TOKEN="$(run_ssh "$REMOTE_TARGET" "tr -d '\r\n' < '$DEPLOY_PATH/apps/api/data/bootstrap-token.txt' 2>/dev/null || true")"

echo "Deployment complete."
if [[ -n "$SETUP_TOKEN" ]]; then
  echo "Setup URL: http://$DEPLOY_HOST/setup?setupToken=$SETUP_TOKEN"
else
  echo "Setup URL: http://$DEPLOY_HOST/setup"
fi
