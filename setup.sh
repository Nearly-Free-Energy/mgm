#!/usr/bin/env bash
# setup.sh — One-command bootstrap for the Metering & Billing Engine.
# Supports local Supabase (via CLI + Docker) or cloud Supabase instances.
#
# Usage:
#   ./setup.sh                     # local mode (default)
#   ./setup.sh --local             # explicit local mode
#   ./setup.sh --docker            # docker mode, full stack in Docker
#   ./setup.sh --cloud             # cloud mode, interactive prompts
#   ./setup.sh --cloud --url=URL --anon-key=KEY --service-role-key=KEY
#                                  # cloud mode, non-interactive
#   ./setup.sh --force             # overwrite existing .env.local

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

log()  { echo -e "${GREEN}[setup]${NC} $*"; }
warn() { echo -e "${YELLOW}[setup]${NC} $*"; }
err()  { echo -e "${RED}[setup]${NC} $*" >&2; }

# ── Flag parsing ─────────────────────────────────────────────────────
MODE="local"
FORCE=false
CLOUD_URL=""
CLOUD_ANON_KEY=""
CLOUD_SERVICE_ROLE_KEY=""

while [ $# -gt 0 ]; do
  case "$1" in
    --local)  MODE="local"; shift ;;
    --docker) MODE="docker"; shift ;;
    --cloud)  MODE="cloud"; shift ;;
    --force)  FORCE=true; shift ;;
    --url=*)  CLOUD_URL="${1#--url=}"; shift ;;
    --anon-key=*)  CLOUD_ANON_KEY="${1#--anon-key=}"; shift ;;
    --service-role-key=*)  CLOUD_SERVICE_ROLE_KEY="${1#--service-role-key=}"; shift ;;
    --help|-h)
      echo "Usage:"
      echo "  ./setup.sh                     Local mode (default)"
      echo "  ./setup.sh --local             Explicit local mode"
      echo "  ./setup.sh --docker            Docker mode, full stack in Docker"
      echo "  ./setup.sh --cloud             Cloud mode, interactive prompts"
      echo "  ./setup.sh --cloud --url=URL --anon-key=KEY --service-role-key=KEY"
      echo "                                 Cloud mode, non-interactive"
      echo "  ./setup.sh --force             Overwrite existing .env.local"
      echo ""
      echo "See docs/setup.md for full documentation."
      exit 0
      ;;
    *)  err "Unknown argument: $1"; exit 1 ;;
  esac
done

# ── Prerequisite checks ─────────────────────────────────────────────
check_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    err "$1 is required but not installed."
    [ -n "${2:-}" ] && err "  Install: $2"
    exit 1
  fi
}

log "Mode: ${MODE}"
log ""

if [ "$MODE" = "docker" ]; then
  # Docker mode: only needs docker + docker compose
  check_command "docker" "https://www.docker.com/products/docker-desktop/"

  if ! docker info >/dev/null 2>&1; then
    err "Docker daemon is not running. Start Docker Desktop and try again."
    exit 1
  fi

  if ! docker compose version >/dev/null 2>&1; then
    err "docker compose is required but not available."
    err "  Install Docker Desktop 4.0+ which includes docker compose."
    exit 1
  fi
else
  # Local/cloud modes: need node + npm
  check_command "node" "nvm install or fnm install (reads .nvmrc), or brew install node@24 (keg-only: add it to PATH); Node.js 24 is required"
  check_command "npm" "bundled with Node.js"

  if [ "$MODE" = "local" ]; then
    check_command "docker" "https://www.docker.com/products/docker-desktop/"

    # Check Docker daemon is running
    if ! docker info >/dev/null 2>&1; then
      err "Docker daemon is not running. Start Docker Desktop and try again."
      exit 1
    fi

    check_command "supabase" "brew install supabase/tap/supabase"

    # supabase/config.toml is written for CLI 3 ([local_smtp], [auth.email]
    # enabled), and 3.4.0, the version package-lock.json pins, runs the Auth
    # version ADR-008 needs. An older 2.x CLI can start the stack without a
    # word, on an older Auth. If the pin in package-lock.json moves, move
    # this floor and docs/setup.md's with it.
    supabase_version=$(supabase --version 2>/dev/null | grep -E '^[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)
    supabase_major=${supabase_version%%.*}
    supabase_minor=${supabase_version#*.}; supabase_minor=${supabase_minor%%.*}
    if [ -z "$supabase_version" ] || [ "$supabase_major" -lt 3 ] || { [ "$supabase_major" -eq 3 ] && [ "$supabase_minor" -lt 4 ]; }; then
      err "Supabase CLI ${supabase_version:-of unknown version} is older than 3.4.0, which this repository needs."
      err "  Upgrade: brew upgrade supabase (docs/setup.md, \"Upgrading to Supabase CLI 3\")"
      exit 1
    fi
  fi
fi

log "Prerequisites OK"
log ""

# ── Helper: generate .env.local ──────────────────────────────────────
generate_env_local() {
  local supabase_url="$1"
  local anon_key="$2"
  local service_role_key="$3"

  cat > .env.local <<ENVEOF
# Request-time runtime configuration (docs/setup.md "Runtime configuration")
MGM_PUBLIC_SUPABASE_URL=${supabase_url}
MGM_PUBLIC_SUPABASE_ANON_KEY=${anon_key}
SUPABASE_SERVICE_ROLE_KEY=${service_role_key}
MGM_APP_URL=http://localhost:3000

# OpenEMS B2B REST API
OPENEMS_B2B_URL=http://localhost:8075
OPENEMS_B2B_USERNAME=admin
OPENEMS_B2B_PASSWORD=Icui4cyou
ENVEOF
}

# ── Helper: check existing .env.local ────────────────────────────────
check_existing_env() {
  if [ -f .env.local ] && [ "$FORCE" = false ]; then
    local existing_url
    existing_url=$(grep -E '^MGM_PUBLIC_SUPABASE_URL=' .env.local | head -n 1 | cut -d= -f2- || echo "")
    if [ -z "$existing_url" ]; then
      warn ".env.local already exists but does not set MGM_PUBLIC_SUPABASE_URL"
    elif echo "$existing_url" | grep -qE '(localhost|127\.0\.0\.1)'; then
      warn ".env.local already exists (pointing at local Supabase)"
    else
      warn ".env.local already exists (pointing at ${existing_url})"
    fi
    # Names v0.0.1/v0.0.2 accepted and later releases no longer read (#79;
    # src/lib/config/retired-names.ts holds the same list - if that list changes, revisit).
    local pair old new retired=false
    for pair in NEXT_PUBLIC_SUPABASE_URL:MGM_PUBLIC_SUPABASE_URL \
                NEXT_PUBLIC_SUPABASE_ANON_KEY:MGM_PUBLIC_SUPABASE_ANON_KEY \
                NEXT_PUBLIC_SUPABASE_COOKIE_NAME:MGM_PUBLIC_SUPABASE_COOKIE_NAME \
                NEXT_PUBLIC_APP_URL:MGM_APP_URL \
                NEXT_PUBLIC_PAYMENT_CALLBACK_URL:MGM_APP_URL; do
      old=${pair%%:*}; new=${pair##*:}
      if grep -qE "^${old}=." .env.local && ! grep -qE "^${new}=." .env.local; then
        warn ".env.local sets ${old}, which is no longer read; rename it to ${new} (docs/setup.md, \"Upgrading from v0.0.1 or v0.0.2\")"
        retired=true
      fi
    done
    if [ "$retired" = true ]; then
      warn "Or use --force to overwrite (in local mode --force also resets the local database)"
    else
      warn "Use --force to overwrite"
    fi
    return 1
  fi
  return 0
}

# ── Seed-migration generation (shared helper, used by local + docker modes) ──
# Copies supabase/migrations/00003_seed.sql.template to the gitignored
# supabase/migrations/00003_seed.sql. The seed users have no password: MGM
# signs people in by email link (RFC #186).
generate_seed_migration() {
  log "Generating supabase/migrations/00003_seed.sql from template..."
  cp supabase/migrations/00003_seed.sql.template supabase/migrations/00003_seed.sql
}

# ── Docker mode ──────────────────────────────────────────────────────
if [ "$MODE" = "docker" ]; then
  if [ "$FORCE" = true ]; then
    log "Force mode: tearing down existing containers and volumes..."
    docker compose down -v
  fi

  # Generate the seed migration before docker compose mounts the migrations dir.
  generate_seed_migration

  log "Building and starting Docker stack..."
  docker compose up --build -d

  # The addresses the stack published: docker-compose.yml lets each host
  # port be chosen (MGM_APP_PORT, MGM_SUPABASE_PORT, MGM_MAIL_PORT, from the
  # environment or a .env file beside it), so ask Docker which it used. A
  # container that is not running answers nothing; then fall back to the
  # environment's value or the default, as the compose file does.
  published() {
    docker compose port "$1" "$2" 2>/dev/null | sed 's/^0\.0\.0\.0:/localhost:/; s/^\[::\]:/localhost:/' | head -n 1
  }
  APP_ADDR="http://$(published mgm-app 3000 || true)"
  [ "$APP_ADDR" = "http://" ] && APP_ADDR="http://localhost:${MGM_APP_PORT:-3000}"
  SUPABASE_ADDR="http://$(published kong 8000 || true)"
  [ "$SUPABASE_ADDR" = "http://" ] && SUPABASE_ADDR="http://localhost:${MGM_SUPABASE_PORT:-54321}"
  MAIL_ADDR="http://$(published mailpit 8025 || true)"
  [ "$MAIL_ADDR" = "http://" ] && MAIL_ADDR="http://localhost:${MGM_MAIL_PORT:-8025}"

  log "Waiting for app to be ready..."
  RETRIES=0
  MAX_RETRIES=60
  until curl -sf "$APP_ADDR/" >/dev/null 2>&1; do
    RETRIES=$((RETRIES + 1))
    if [ "$RETRIES" -ge "$MAX_RETRIES" ]; then
      err "App did not become ready within ${MAX_RETRIES} seconds."
      err "Check logs with: docker compose logs"
      exit 1
    fi
    sleep 1
  done

  log ""
  log "=== Setup Complete (docker mode) ==="
  log ""
  log "  App:         $APP_ADDR"
  log "  Supabase:    $SUPABASE_ADDR"
  log "  Mail:        $MAIL_ADDR (sign-in links arrive here)"
  log ""
  log "  Sign in as:  admin@example.org (email link; docs/setup.md)"
  log ""
  log "Useful commands:"
  log "  docker compose logs -f         Follow logs"
  log "  docker compose stop            Stop (preserves data)"
  log "  docker compose down            Stop + remove containers (preserves data)"
  log "  docker compose down -v         Stop + remove everything (fresh start)"
  log ""

# ── Local mode ───────────────────────────────────────────────────────
elif [ "$MODE" = "local" ]; then
  # The local database gets a throwaway credential encryption key. With this
  # set, `supabase start` (on a new database) and `supabase db reset` add the
  # opt-in entry from supabase/config.toml [db.vault] to Vault before the
  # migrations run. See docs/runbooks/dek.md.
  export MGM_ALLOW_DEV_CREDENTIAL_KEY=1

  # Step 1: Start local Supabase
  log "Starting local Supabase..."
  supabase start

  # Step 2: Apply migrations + seed
  # --force is the upgrade path for the AB entity-model rewrite: the old schema
  # (meters / tenants / system_admin) is incompatible with the new migrations, so
  # `supabase db reset --yes` wipes and re-applies cleanly.
  if [ -f .env.local ] && [ "$FORCE" = false ]; then
    log "Supabase already configured. Skipping db reset (use --force to reset database)."
  else
    generate_seed_migration

    log "Applying migrations and seed data..."
    supabase db reset --yes
  fi

  # Step 3: Generate .env.local
  if check_existing_env; then
    log "Generating .env.local from local Supabase..."

    # Map supabase status env var names to the names our app expects
    supabase status -o env 2>/dev/null | awk -F= '
      /^API_URL=/ { print "MGM_PUBLIC_SUPABASE_URL=" substr($0, index($0,"=")+1) }
      /^ANON_KEY=/ { print "MGM_PUBLIC_SUPABASE_ANON_KEY=" substr($0, index($0,"=")+1) }
      /^SERVICE_ROLE_KEY=/ { print "SUPABASE_SERVICE_ROLE_KEY=" substr($0, index($0,"=")+1) }
    ' > .env.local

    # Validate we got all three values
    if ! grep -q '^MGM_PUBLIC_SUPABASE_URL=' .env.local || \
       ! grep -q '^MGM_PUBLIC_SUPABASE_ANON_KEY=' .env.local || \
       ! grep -q '^SUPABASE_SERVICE_ROLE_KEY=' .env.local; then
      err "Failed to extract Supabase credentials from 'supabase status'"
      rm -f .env.local
      exit 1
    fi

    # Append the application origin, the mail settings, OpenEMS defaults and
    # the localhost opt-in for the seeded OpenEMS backend URL (cloud mode does
    # not write it: a cloud database is not this machine's development setup).
    # MGM signs people in by email link and the mail sender has no default, so
    # local mode points it at the local Supabase's mail catcher: the SMTP port
    # is [local_smtp] smtp_port in supabase/config.toml (if that port moves,
    # move it here and in .env.local.example), and the two values are the ones
    # .env.local.example gives (scripts/tests/test_setup_local_env.py fails
    # while either differs). Cloud mode writes neither: it starts no local
    # Supabase, so no mail catcher listens on this machine.
    cat >> .env.local <<'ENVEOF'
MGM_APP_URL=http://localhost:3000

# Mail for sign-in links: the local mail catcher (read it at http://127.0.0.1:54324)
MGM_SMTP_URL=smtp://127.0.0.1:54325
MGM_MAIL_FROM=MGM <no-reply@localhost.test>

# OpenEMS B2B REST API
OPENEMS_B2B_URL=http://localhost:8075
OPENEMS_B2B_USERNAME=admin
OPENEMS_B2B_PASSWORD=Icui4cyou

# Development only: lets a microgrid's OpenEMS backend URL name localhost,
# as the seed's http://localhost:8075 does. Never set it in production.
MGM_OPENEMS_ALLOW_LOCALHOST=1
ENVEOF

    log ".env.local created (local mode)"
  fi

  # Step 4: Install dependencies
  log "Installing npm dependencies..."
  npm install

  # Step 5: Summary
  log ""
  log "=== Setup Complete (local mode) ==="
  log ""
  log "  App:         http://localhost:3000"
  log "  Studio:      http://127.0.0.1:54323"
  log "  Mailpit:     http://127.0.0.1:54324"
  log "  Database:    postgresql://postgres:postgres@127.0.0.1:54322/postgres"
  log ""
  log "  Sign in as:  admin@example.org (email link; docs/setup.md)"
  log ""
  log "Next steps:"
  log "  npm run dev"
  log ""

# ── Cloud mode ───────────────────────────────────────────────────────
elif [ "$MODE" = "cloud" ]; then
  # Step 1: Collect credentials
  HAS_FLAGS=false

  if [ -n "$CLOUD_URL" ] || [ -n "$CLOUD_ANON_KEY" ] || [ -n "$CLOUD_SERVICE_ROLE_KEY" ]; then
    HAS_FLAGS=true
  fi

  if [ "$HAS_FLAGS" = true ]; then
    # Non-interactive: all three must be provided
    if [ -z "$CLOUD_URL" ] || [ -z "$CLOUD_ANON_KEY" ] || [ -z "$CLOUD_SERVICE_ROLE_KEY" ]; then
      err "Provide all three flags (--url, --anon-key, --service-role-key) or none for interactive mode."
      exit 1
    fi
  else
    # Interactive: prompt for all three
    log "Enter your Supabase project credentials:"
    echo ""
    read -rp "  Supabase URL: " CLOUD_URL
    read -rp "  Anon key: " CLOUD_ANON_KEY
    read -rp "  Service role key: " CLOUD_SERVICE_ROLE_KEY
    echo ""
  fi

  # Validate
  if [ -z "$CLOUD_URL" ] || [ -z "$CLOUD_ANON_KEY" ] || [ -z "$CLOUD_SERVICE_ROLE_KEY" ]; then
    err "All three Supabase credentials are required."
    exit 1
  fi

  if ! echo "$CLOUD_URL" | grep -qE '^https://'; then
    warn "Supabase URL should start with https:// (got: ${CLOUD_URL})"
  fi

  # Step 2: Generate .env.local
  if check_existing_env; then
    log "Generating .env.local (cloud mode)..."
    generate_env_local "$CLOUD_URL" "$CLOUD_ANON_KEY" "$CLOUD_SERVICE_ROLE_KEY"
    log ".env.local created (cloud mode)"
  fi

  # Step 3: Install dependencies
  log "Installing npm dependencies..."
  npm install

  # Step 4: Summary
  log ""
  log "=== Setup Complete (cloud mode) ==="
  log ""
  log "  App:         http://localhost:3000"
  log "  Supabase:    ${CLOUD_URL}"
  log ""
  log "Next steps:"
  log "  npm run dev"
  log ""
fi
