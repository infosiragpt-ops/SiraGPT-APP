#!/usr/bin/env bash
# Versioned, fail-closed Level-2 rollback for Lenovo production (iliagpt).
#
# Coordinates under the shared lock barrier ($DEPLOY/.siragpt-publish.lock +
# legacy /tmp/siragpt-publish.lock), stops runner and doc-sandbox producers
# before draining ephemeral containers and retagging siragpt-doc-sandbox:latest,
# restores ONLY GIT_COMMIT and SIRAGPT_VERSION in .env, restarts services in
# dependency order, verifies live health, and retains locks in DEGRADED state
# on any post-mutation failure or signal interruption.
#
# Never prints .env contents or secrets, never runs down -v or prune, and
# never masks docker/curl command failures.
set -Eeuo pipefail
umask 077
export LC_ALL=C

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
DEPLOY="${SIRAGPT_DEPLOY_DIR:-/home/user/deployments/iliagpt}"
REPO="${SIRAGPT_REPO_DIR:-/home/user/SiraGPT-APP}"
LEGACY_LOCK="${SIRAGPT_LEGACY_LOCK:-/tmp/siragpt-publish.lock}"
ORIGIN="${SIRAGPT_ORIGIN:-https://siragpt.com}"
LOCK_HELPER="${SIRAGPT_LOCK_HELPER:-$SCRIPT_DIR/publish-lock.sh}"

BACKUP=''
TARGET_COMMIT=''
PRIOR_DOC_SANDBOX=''
PRIOR_PRESERVE_SHA=''
CATALOG_SHA=''
RUNNER_CONTAINER='siragpt-github-runner'
SANDBOX_CONTAINER='siragpt-sandbox'
DRAIN_TIMEOUT=60
HEALTH_ATTEMPTS=24
HEALTH_INTERVAL=5

exec 3>&1
die() { printf '[rollback] %s\n' "$1" >&3; exit "${2:-1}"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --backup) BACKUP=${2:-}; shift 2 ;;
    --target-commit) TARGET_COMMIT=${2:-}; shift 2 ;;
    --doc-sandbox-image) PRIOR_DOC_SANDBOX=${2:-}; shift 2 ;;
    --preserve-sha) PRIOR_PRESERVE_SHA=${2:-}; shift 2 ;;
    --catalog-sha) CATALOG_SHA=${2:-}; shift 2 ;;
    --runner-container) RUNNER_CONTAINER=${2:-}; shift 2 ;;
    --sandbox-container) SANDBOX_CONTAINER=${2:-}; shift 2 ;;
    --drain-timeout) DRAIN_TIMEOUT=${2:-}; shift 2 ;;
    --health-attempts) HEALTH_ATTEMPTS=${2:-}; shift 2 ;;
    --health-interval) HEALTH_INTERVAL=${2:-}; shift 2 ;;
    *) die "Unknown option: $1" 1 ;;
  esac
done

[[ -n $BACKUP && -d $BACKUP && ! -L $BACKUP ]] || die '--backup must be an existing non-symlink backup directory.' 1
[[ $TARGET_COMMIT =~ ^[0-9a-f]{40}$ ]] || die '--target-commit must be a full 40-char lowercase SHA.' 1
[[ $PRIOR_DOC_SANDBOX =~ ^sha256:[0-9a-f]{64}$ ]] || die '--doc-sandbox-image must be sha256:<64-hex>.' 1
[[ $PRIOR_PRESERVE_SHA =~ ^[0-9a-f]{64}$ ]] || die '--preserve-sha must be a 64-hex SHA-256.' 1
if [[ -n $CATALOG_SHA ]]; then
  [[ $CATALOG_SHA =~ ^[0-9a-f]{64}$ ]] || die '--catalog-sha must be a 64-hex SHA-256.' 1
fi
[[ $DRAIN_TIMEOUT =~ ^[0-9]+$ && $HEALTH_ATTEMPTS =~ ^[0-9]+$ && $HEALTH_INTERVAL =~ ^[0-9]+$ ]] \
  || die '--drain-timeout, --health-attempts, and --health-interval must be non-negative integers.' 1
[[ -d $DEPLOY && ! -L $DEPLOY ]] || die 'Deployment directory is missing or unsafe.' 1
[[ -f $LOCK_HELPER && ! -L $LOCK_HELPER ]] || die 'publish-lock.sh helper is missing or unsafe.' 1

for req in "$DEPLOY/.env" "$DEPLOY/compose.yaml" "$BACKUP/release.keys" "$BACKUP/rollback.yaml"; do
  [[ -f $req && ! -L $req ]] || die "Required file is missing or unsafe: $req" 1
done

# Validate release.keys contains unique GIT_COMMIT==TARGET_COMMIT and unique SIRAGPT_VERSION.
awk -F= -v target="$TARGET_COMMIT" '
  $1 == "GIT_COMMIT" { g++; if ($2 != target) bad = 1 }
  $1 == "SIRAGPT_VERSION" { v++; if (length($2) == 0) bad = 1 }
  END { exit !(g == 1 && v == 1 && bad == 0) }
' "$BACKUP/release.keys" || die 'Backup release.keys must define unique GIT_COMMIT matching --target-commit and non-empty SIRAGPT_VERSION.' 1

export SIRAGPT_DEPLOY_DIR="$DEPLOY"
export SIRAGPT_REPO_DIR="$REPO"
export SIRAGPT_LEGACY_LOCK="$LEGACY_LOCK"
export SIRAGPT_ORIGIN="$ORIGIN"

COMPOSE=(docker compose -p iliagpt -f "$DEPLOY/compose.yaml" --env-file "$DEPLOY/.env")

LOCK_TOKEN=''
LOCK_ACQUIRED=0
MUTATED=0
VERIFIED=0
PHASE='preflight'
RUNNER_WAS_RUNNING=0
SANDBOX_WAS_RUNNING=0

# Acquire shared + legacy locks in canonical order before any probes or mutations.
acquire_out=''
acquire_rc=0
acquire_out=$(bash "$LOCK_HELPER" acquire --holder rollback-reviewed --target "$TARGET_COMMIT" --pid "$$" --with-legacy) || acquire_rc=$?
if [[ $acquire_rc -ne 0 ]]; then
  die "Failed to acquire shared publication lock (rc=$acquire_rc); refusing rollback." "$acquire_rc"
fi
LOCK_TOKEN=${acquire_out#SIRAGPT_LOCK_TOKEN=}
[[ $LOCK_TOKEN =~ ^[0-9a-f]{32,64}$ ]] || die 'Lock helper returned an invalid ownership token.' 2
LOCK_ACQUIRED=1

finish() {
  local status=$?
  trap - EXIT INT TERM HUP
  set +e
  if [[ $LOCK_ACQUIRED == 1 ]]; then
    if [[ $status == 0 && $VERIFIED == 1 ]]; then
      if ! bash "$LOCK_HELPER" release --token "$LOCK_TOKEN" --with-legacy; then
        printf '[rollback] CRITICAL: failed to release lock cleanly after verified rollback.\n' >&3
        status=2
      fi
    elif [[ $MUTATED == 0 ]]; then
      if ! bash "$LOCK_HELPER" release --token "$LOCK_TOKEN" --with-legacy; then
        printf '[rollback] CRITICAL: failed to release lock after pre-mutation abort.\n' >&3
        status=2
      else
        printf '[rollback] Aborted before any production mutation (phase=%s, rc=%s); locks released.\n' "$PHASE" "$status" >&3
      fi
    else
      bash "$LOCK_HELPER" mark-degraded \
        --token "$LOCK_TOKEN" \
        --holder rollback-reviewed \
        --phase "$PHASE" \
        --reason "aborted_with_status_${status}" \
        --target "$TARGET_COMMIT" \
        --backup "$BACKUP" || true
      printf '[rollback] CRITICAL: rollback aborted after mutation (phase=%s, rc=%s); locks RETAINED in DEGRADED state.\n' "$PHASE" "$status" >&3
      printf '[rollback] Recover after fixing state via: bash %s recover --verify-commit %s --expected-doc-sandbox-image %s --expected-preserve-sha %s\n' \
        "$LOCK_HELPER" "$TARGET_COMMIT" "$PRIOR_DOC_SANDBOX" "$PRIOR_PRESERVE_SHA" >&3
      status=2
    fi
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# Rewrite ONLY GIT_COMMIT and SIRAGPT_VERSION in $DEPLOY/.env (BusyBox awk compatible).
write_release_keys() {
  local temporary
  temporary=$(mktemp "$DEPLOY/.env.rollback.XXXXXX") || return 1
  if ! awk 'FILENAME == ARGV[1] { split($0,a,"="); values[a[1]]=$0; next }
    /^[[:space:]]*(export[[:space:]]+)?(GIT_COMMIT|SIRAGPT_VERSION)[[:space:]]*=/ {
      key=$0; sub(/^[[:space:]]*(export[[:space:]]+)?/,"",key); sub(/[[:space:]]*=.*/,"",key);
      if (!seen[key]++ && key in values) print values[key]; next }
    { print } END { if (!seen["GIT_COMMIT"]) print values["GIT_COMMIT"];
      if (!seen["SIRAGPT_VERSION"]) print values["SIRAGPT_VERSION"] }' "$1" "$DEPLOY/.env" > "$temporary"; then
    rm -f "$temporary"
    return 1
  fi
  chmod 600 "$temporary" && mv "$temporary" "$DEPLOY/.env"
}

container_exists() {
  local name=$1 found
  found=$(docker ps -a --filter "name=^/${name}$" --format '{{.Names}}') || return 2
  [[ $found == "$name" ]]
}

container_status() {
  local name=$1 st
  st=$(docker inspect --format '{{.State.Status}}' "$name") || return 1
  printf '%s' "$st"
}

healthy() {
  local service id st
  if [[ $# == 0 ]]; then set -- runner backend frontend; fi
  for service in "$@"; do
    id=$("${COMPOSE[@]}" ps -q "$service") || return 1
    [[ -n $id && $id != *$'\n'* ]] || return 1
    st=$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$id") || return 1
    [[ $st == 'running healthy' ]] || return 1
  done
}

wait_services() {
  local attempt
  for ((attempt = 0; attempt < HEALTH_ATTEMPTS; attempt++)); do
    if healthy "$@"; then return 0; fi
    sleep "$HEALTH_INTERVAL"
  done
  return 1
}

http_release() {
  local expected=$1 backend
  backend=$("${COMPOSE[@]}" ps -q backend) || return 1
  [[ -n $backend && $backend != *$'\n'* ]] || return 1
  curl --fail --silent --show-error --connect-timeout 5 --max-time 15 -H 'Cache-Control: no-cache' "$ORIGIN/api/version" |
    docker exec -i "$backend" node -e 'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>{try{if(JSON.parse(s).commit!==process.argv[1])process.exit(1)}catch{process.exit(1)}})' "$expected" || return 1
  curl --fail --silent --show-error --connect-timeout 5 --max-time 15 -H 'Cache-Control: no-cache' "$ORIGIN/api/health/ready" |
    docker exec -i "$backend" node -e 'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>{try{const j=JSON.parse(s);if(j.status!=="healthy"||!Array.isArray(j.checks))process.exit(1);for(const n of ["database","redis","migrations"]){const c=j.checks.filter(x=>x.name===n);if(c.length!==1||c[0].status!=="healthy")process.exit(1)}if(j.checks.some(c=>c.critical&&c.status!=="healthy"))process.exit(1)}catch{process.exit(1)}})'
}

wait_release() {
  local expected=$1 attempt
  for ((attempt = 0; attempt < HEALTH_ATTEMPTS; attempt++)); do
    if healthy && http_release "$expected"; then return 0; fi
    sleep "$HEALTH_INTERVAL"
  done
  return 1
}

verify_doc_sandbox_image() {
  local ref=$1 actual_id actual_sha
  actual_id=$(docker image inspect --format '{{.Id}}' "$ref") || return 1
  [[ $actual_id == "$PRIOR_DOC_SANDBOX" ]] || return 1
  docker run --rm --network none --entrypoint python3 "$ref" /opt/sira/verify_env.py >/dev/null || return 1
  actual_sha=$(docker run --rm --network none --entrypoint python3 "$ref" -c 'import hashlib; print(hashlib.sha256(open("/opt/sira/sira_preserve.py","rb").read()).hexdigest())') || return 1
  [[ $actual_sha == "$PRIOR_PRESERVE_SHA" ]]
}

# --- Phase 0: Pre-mutation checks (fail closed without touching production) ---
PHASE='preflight_compose_and_images'
"${COMPOSE[@]}" config -q || die 'Compose configuration check failed.' 1
rollback_img_count=0
while read -r rollback_img; do
  [[ -n $rollback_img ]] || continue
  docker image inspect --format '{{.Id}}' "$rollback_img" >/dev/null \
    || die "Rollback image referenced by rollback.yaml is missing: $rollback_img" 1
  rollback_img_count=$((rollback_img_count + 1))
done < <(awk '/^[[:space:]]+image:[[:space:]]+/ { print $2 }' "$BACKUP/rollback.yaml")
(( rollback_img_count >= 3 )) || die 'Backup rollback.yaml must reference at least 3 service images (runner, backend, frontend).' 1
verify_doc_sandbox_image "$PRIOR_DOC_SANDBOX" || die 'Prior doc-sandbox image failed digest, verify_env.py, or sira_preserve.py SHA check.' 1

if [[ -n $CATALOG_SHA ]]; then
  [[ -f $REPO/backend/scripts/verify-agent-sandbox-runtime.cjs && ! -L $REPO/backend/scripts/verify-agent-sandbox-runtime.cjs ]] \
    || die 'verify-agent-sandbox-runtime.cjs is missing in REPO.' 1
fi

PHASE='preflight_runner_idle'
runner_check_rc=0
container_exists "$RUNNER_CONTAINER" || runner_check_rc=$?
if [[ $runner_check_rc == 2 ]]; then
  die 'Failed to query runner container via docker ps (fail closed).' 1
elif [[ $runner_check_rc == 0 ]]; then
  runner_state=$(container_status "$RUNNER_CONTAINER") || die 'Failed to inspect runner container state.' 1
  if [[ $runner_state == running ]]; then
    RUNNER_WAS_RUNNING=1
    runner_procs=$(docker top "$RUNNER_CONTAINER") || die 'Failed to inspect running processes inside runner container.' 1
    if printf '%s\n' "$runner_procs" | grep -q 'Runner\.Worker'; then
      die 'An active GitHub Actions Runner.Worker job is running; refusing to interrupt active workflow.' 1
    fi
  fi
fi

PHASE='preflight_sandbox_state'
sandbox_check_rc=0
container_exists "$SANDBOX_CONTAINER" || sandbox_check_rc=$?
if [[ $sandbox_check_rc == 2 ]]; then
  die 'Failed to query sandbox container via docker ps (fail closed).' 1
elif [[ $sandbox_check_rc == 0 ]]; then
  sandbox_state=$(container_status "$SANDBOX_CONTAINER") || die 'Failed to inspect sandbox container state.' 1
  if [[ $sandbox_state == running ]]; then
    SANDBOX_WAS_RUNNING=1
  fi
fi

# --- Mutation boundary: write crash-safe degraded guard BEFORE first mutation ---
MUTATED=1
PHASE='marking_in_progress'
bash "$LOCK_HELPER" mark-degraded \
  --token "$LOCK_TOKEN" \
  --holder rollback-reviewed \
  --phase rollback_in_progress \
  --reason rollback_in_progress \
  --target "$TARGET_COMMIT" \
  --backup "$BACKUP" || die 'Failed to persist crash-safe rollback_in_progress guard.' 2

# --- Phase 1: Stop GitHub runner to close workflow admission window ---
if [[ $RUNNER_WAS_RUNNING == 1 ]]; then
  PHASE='stopping_runner'
  docker stop "$RUNNER_CONTAINER" >/dev/null || die "Failed to stop runner container $RUNNER_CONTAINER." 2
  [[ $(container_status "$RUNNER_CONTAINER") == exited ]] || die "Runner container $RUNNER_CONTAINER is not exited after stop." 2
fi

# --- Phase 2: Stop job producers (backend + siragpt-sandbox) ---
PHASE='stopping_producers'
"${COMPOSE[@]}" stop backend >/dev/null || die 'Failed to stop backend service.' 2
if [[ $SANDBOX_WAS_RUNNING == 1 ]]; then
  docker stop "$SANDBOX_CONTAINER" >/dev/null || die "Failed to stop sandbox container $SANDBOX_CONTAINER." 2
  [[ $(container_status "$SANDBOX_CONTAINER") == exited ]] || die "Sandbox container $SANDBOX_CONTAINER is not exited after stop." 2
fi

# --- Phase 3: Drain ALL ephemeral doc-sandbox containers (fail-closed docker ps) ---
PHASE='draining_doc_sandbox'
drained=0
for ((elapsed = 0; elapsed <= DRAIN_TIMEOUT; elapsed++)); do
  by_ancestor=$(docker ps -q --filter "ancestor=siragpt-doc-sandbox:latest") || die 'docker ps (ancestor filter) failed during drain.' 2
  all_running=$(docker ps --format '{{.ID}} {{.Image}} {{.Names}}') || die 'docker ps (format) failed during drain.' 2
  by_pattern=$(printf '%s\n' "$all_running" | awk '$2 ~ /^siragpt-doc-sandbox([:@]|$)/ || $3 ~ /^(sira-doc-|sira-pip-)/ { print $1 }')
  if [[ -z $by_ancestor && -z $by_pattern ]]; then
    drained=1
    break
  fi
  if (( elapsed < DRAIN_TIMEOUT )); then
    sleep 1
  fi
done
[[ $drained == 1 ]] || die "Ephemeral doc-sandbox containers did not drain within ${DRAIN_TIMEOUT}s." 2

# --- Phase 4: Retag and verify siragpt-doc-sandbox:latest while producers are stopped ---
PHASE='retagging_doc_sandbox'
docker image tag "$PRIOR_DOC_SANDBOX" siragpt-doc-sandbox:latest >/dev/null || die 'Failed to retag siragpt-doc-sandbox:latest.' 2
verify_doc_sandbox_image siragpt-doc-sandbox:latest || die 'Retagged siragpt-doc-sandbox:latest failed post-retag verification.' 2

# --- Phase 5: Restore ONLY GIT_COMMIT and SIRAGPT_VERSION in .env ---
PHASE='restoring_env_keys'
write_release_keys "$BACKUP/release.keys" || die 'Failed to restore release keys in deployment .env.' 2
restored_commit=$(awk -F= '/^[[:space:]]*(export[[:space:]]+)?GIT_COMMIT[[:space:]]*=/ {
  v=$0; sub(/^[^=]*=/, "", v); gsub(/^[[:space:]]+|[[:space:]]+$/, "", v); print v; c++
} END { if (c != 1) exit 1 }' "$DEPLOY/.env") || die 'Restored .env does not have a unique GIT_COMMIT key.' 2
[[ $restored_commit == "$TARGET_COMMIT" ]] || die 'Restored .env GIT_COMMIT does not match target commit.' 2

# --- Phase 6: Bring services up in safe dependency order and verify ---
PHASE='starting_services'
if [[ $SANDBOX_WAS_RUNNING == 1 ]]; then
  docker start "$SANDBOX_CONTAINER" >/dev/null || die "Failed to restart sandbox container $SANDBOX_CONTAINER." 2
  [[ $(container_status "$SANDBOX_CONTAINER") == running ]] || die "Sandbox container $SANDBOX_CONTAINER is not running after start." 2
fi

unset GIT_COMMIT SIRAGPT_VERSION
"${COMPOSE[@]}" -f "$BACKUP/rollback.yaml" up -d --no-deps --no-build --pull never runner frontend >/dev/null \
  || die 'Failed to start rollback runner/frontend services.' 2
wait_services runner frontend || die 'Rollback runner/frontend did not become healthy.' 2

"${COMPOSE[@]}" -f "$BACKUP/rollback.yaml" up -d --no-deps --no-build --pull never backend >/dev/null \
  || die 'Failed to start rollback backend service.' 2
wait_release "$TARGET_COMMIT" || die 'Rollback backend health or public release verification failed.' 2

# --- Phase 7: Verify restored backend reaches exact doc-sandbox runtime ---
if [[ -n $CATALOG_SHA ]]; then
  PHASE='verifying_sandbox_runtime'
  backend_id=$("${COMPOSE[@]}" ps -q backend) || die 'Could not identify restored backend container.' 2
  [[ -n $backend_id && $backend_id != *$'\n'* ]] || die 'Expected a single restored backend container.' 2
  docker exec -w /app -i "$backend_id" node - "$CATALOG_SHA" < "$REPO/backend/scripts/verify-agent-sandbox-runtime.cjs" >/dev/null \
    || die 'Restored backend failed verify-agent-sandbox-runtime.cjs probe.' 2
fi

# --- Phase 8: Restore runner admission only after full production verification ---
if [[ $RUNNER_WAS_RUNNING == 1 ]]; then
  PHASE='restarting_runner'
  docker start "$RUNNER_CONTAINER" >/dev/null || die "Failed to restart runner container $RUNNER_CONTAINER." 2
  [[ $(container_status "$RUNNER_CONTAINER") == running ]] || die "Runner container $RUNNER_CONTAINER is not running after start." 2
fi

# --- Phase 9: Clear rollback_in_progress crash guard and mark verified ---
PHASE='clearing_in_progress_guard'
bash "$LOCK_HELPER" clear-in-progress-degraded --token "$LOCK_TOKEN" --expected-reason rollback_in_progress \
  || die 'Failed to clear rollback_in_progress guard.' 2

VERIFIED=1
PHASE='complete'
printf '[rollback] Verified rollback to %s; releasing locks.\n' "$TARGET_COMMIT" >&3
