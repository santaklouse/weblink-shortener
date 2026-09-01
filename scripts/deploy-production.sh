#!/usr/bin/env sh

set -eu

project_directory=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$project_directory"

if [ ! -d .git ]; then
    echo "Deployment must run from a Git checkout." >&2
    exit 1
fi

for command_name in git docker; do
    if ! command -v "$command_name" >/dev/null 2>&1; then
        echo "Required command is missing: $command_name" >&2
        exit 1
    fi
done

if ! docker compose version >/dev/null 2>&1; then
    echo "Docker Compose v2 is required." >&2
    exit 1
fi

if [ ! -f .env ]; then
    echo "Missing $project_directory/.env" >&2
    exit 1
fi

if ! grep -Eq '^NODE_ENV=production$' .env; then
    echo "Production requires NODE_ENV=production in .env." >&2
    exit 1
fi

pocketbase_volume_name=$(sed -n 's/^POCKETBASE_VOLUME_NAME=//p' .env | tail -n 1)
case "$pocketbase_volume_name" in
    ''|*[!A-Za-z0-9_.-]*|.*|-*)
        echo "POCKETBASE_VOLUME_NAME must contain the existing PocketBase Docker volume name." >&2
        exit 1
        ;;
esac

if ! docker volume inspect "$pocketbase_volume_name" >/dev/null 2>&1; then
    echo "PocketBase volume '$pocketbase_volume_name' does not exist." >&2
    echo "Refusing to deploy against a new empty database volume." >&2
    exit 1
fi

if ! docker run --rm \
    --volume "$pocketbase_volume_name:/pb_data:ro" \
    alpine:3.22 \
    sh -ec 'test -s /pb_data/data.db'; then
    echo "PocketBase volume '$pocketbase_volume_name' has no data.db file." >&2
    echo "Refusing to deploy because this would start the application with an empty database." >&2
    exit 1
fi

current_branch=$(git symbolic-ref --quiet --short HEAD || true)
if [ "$current_branch" != "main" ]; then
    echo "Production deployment is allowed only from main; current branch: $current_branch" >&2
    exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
    echo "The working tree contains local changes. Commit or stash them before deployment." >&2
    git status --short >&2
    exit 1
fi

lock_directory=.git/weblink-production-deploy.lock
if ! mkdir "$lock_directory" 2>/dev/null; then
    echo "Another production deployment appears to be running." >&2
    exit 1
fi
trap 'rmdir "$lock_directory" 2>/dev/null || true' EXIT INT TERM

previous_commit=$(git rev-parse HEAD)
echo "Fetching origin/main..."
git fetch origin main

if ! git merge-base --is-ancestor HEAD origin/main; then
    echo "Local main has commits that are not a fast-forward of origin/main." >&2
    exit 1
fi

git merge --ff-only origin/main
target_commit=$(git rev-parse HEAD)

echo "Running application checks for ${target_commit}..."
docker run --rm \
    --env npm_config_cache=/tmp/npm-cache \
    --env npm_config_userconfig=/dev/null \
    --volume "$project_directory:/source:ro" \
    --workdir /tmp/check \
    node:22-alpine \
    sh -ec '
        cp /source/package.json /source/package-lock.json .
        cp -R /source/public /source/scripts /source/src /source/test .
        npm ci --ignore-scripts
        npm run check
    '

echo "Validating the production Compose configuration..."
docker compose --profile telegram config --quiet

nginx_binding=$(sed -n 's/^NGINX_PORT=//p' .env | tail -n 1)
nginx_port=${nginx_binding##*:}
case "$nginx_port" in
    ''|*[!0-9]*)
        echo "NGINX_PORT must end with a numeric TCP port." >&2
        exit 1
        ;;
esac

current_nginx_id=$(docker compose ps --quiet nginx 2>/dev/null || true)
current_nginx_name=""
if [ -n "$current_nginx_id" ]; then
    current_nginx_name=$(docker inspect --format '{{.Name}}' "$current_nginx_id" | sed 's#^/##')
fi
for container_id in $(docker ps --quiet --filter "publish=$nginx_port"); do
    container_name=$(docker inspect --format '{{.Name}}' "$container_id" | sed 's#^/##')
    if [ "$container_name" != "$current_nginx_name" ]; then
        echo "NGINX_PORT $nginx_port is already used by container $container_name." >&2
        echo "Choose a free local port in .env before deployment." >&2
        exit 1
    fi
done

echo "Refreshing base images..."
docker compose --profile telegram pull --ignore-buildable
docker compose --profile telegram build --pull

echo "Starting production services..."
if ! docker compose --profile telegram up \
    --detach \
    --remove-orphans \
    --wait \
    --wait-timeout 180; then
    echo "Deployment failed. Previous Git commit: ${previous_commit}" >&2
    echo "Inspect services with: docker compose --profile telegram ps" >&2
    echo "Inspect logs with: docker compose --profile telegram logs --tail=200" >&2
    exit 1
fi

docker compose exec -T app node -e \
    "fetch('http://127.0.0.1:3000/health').then((response) => { if (!response.ok) process.exit(1); return response.json(); }).then((body) => { if (body.status !== 'ok') process.exit(1); }).catch(() => process.exit(1));"

echo "Production deployment completed."
echo "Previous commit: ${previous_commit}"
echo "Current commit:  ${target_commit}"
docker compose --profile telegram ps
