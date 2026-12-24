#!/usr/bin/env bash
# Shared, fail-closed Lenovo publication/rollback/backup/runtime lock barrier.
#
# Uses an atomic directory mutex under the bind-mounted deployment directory
# ($DEPLOY/.siragpt-publish.lock), which is shared across the self-hosted
# GitHub Actions runner container, the deploy bastion container, and the host.
# Also coordinates with the legacy container-local /tmp/siragpt-publish.lock
# during rollout transition.
#
# Never prints .env secrets, never runs rm -rf on lock paths, and never clears
# a degraded lock without live verification probes.
set -Eeuo pipefail
umask 077
export LC_ALL=C

DEPLOY="${SIRAGPT_DEPLOY_DIR:-/home/user/deployments/iliagpt}"
REPO="${SIRAGPT_REPO_DIR:-/home/user/SiraGPT-APP}"
LEGACY_LOCK="${SIRAGPT_LEGACY_LOCK:-/tmp/siragpt-publish.lock}"
ORIGIN="${SIRAGPT_ORIGIN:-https://siragpt.com}"
SHARED_LOCK="$DEPLOY/.siragpt-publish.lock"

err() { printf '[publish-lock] %s\n' "$1" >&2; }
die() { err "$1"; exit "${2:-1}"; }

require_deploy_dir() {
  [[ -n $DEPLOY && -d $DEPLOY && ! -L $DEPLOY ]] || die 'Deployment directory is missing or unsafe.' 1
  [[ ! -L $SHARED_LOCK ]] || die 'Shared lock path must not be a symbolic link.' 2
  [[ ! -L $LEGACY_LOCK ]] || die 'Legacy lock path must not be a symbolic link.' 2
}

generate_token() {
  local token
  token=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \t\r\n') || return 1
  [[ $token =~ ^[0-9a-f]{32}$ ]] || return 1
  printf '%s' "$token"
}

sanitize_field() {
  printf '%s' "$1" | tr -cd 'A-Za-z0-9._:/+-'
}

read_field() {
  local file=$1 key=$2
  [[ -f $file && ! -L $file ]] || return 1
  awk -F= -v k="$key" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' "$file"
}

write_receipt() {
  local dest=$1 content=$2 tmp
  [[ -d $SHARED_LOCK && ! -L $SHARED_LOCK ]] || return 1
  [[ ! -L $dest ]] || return 1
  tmp=$(mktemp "$SHARED_LOCK/.tmp.XXXXXX") || return 1
  if ! printf '%s' "$content" > "$tmp" || ! chmod 600 "$tmp" || ! mv "$tmp" "$dest"; then
    rm -f "$tmp"
    return 1
  fi
}

print_receipt_summary() {
  local label=$1 file=$2 key val
  [[ -f $file && ! -L $file ]] || return 0
  printf '[publish-lock] %s:' "$label" >&2
  for key in status holder phase reason target previous backup pid host started_at timestamp; do
    val=$(read_field "$file" "$key" || true)
    if [[ -n $val ]]; then
      printf ' %s=%s' "$key" "$(sanitize_field "$val")" >&2
    fi
  done
  printf '\n' >&2
}

verify_owner_token() {
  local token=$1 actual
  [[ $token =~ ^[0-9a-f]{32,64}$ ]] || return 1
  [[ -d $SHARED_LOCK && ! -L $SHARED_LOCK ]] || return 1
  [[ -f $SHARED_LOCK/owner && ! -L $SHARED_LOCK/owner ]] || return 1
  actual=$(read_field "$SHARED_LOCK/owner" token) || return 1
  [[ -n $actual && $actual == "$token" ]]
}

cleanup_own_shared_lock() {
  local token=$1
  if verify_owner_token "$token" && [[ ! -e $SHARED_LOCK/degraded ]]; then
    rm -f "$SHARED_LOCK/owner" && rmdir "$SHARED_LOCK" || return 1
  fi
}

cmd_acquire() {
  local holder=unknown target=none previous=none caller_pid="$$" legacy_mode=none token host_name now content
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --holder) holder=${2:-}; shift 2 ;;
      --target) target=${2:-}; shift 2 ;;
      --previous) previous=${2:-}; shift 2 ;;
      --pid) caller_pid=${2:-}; shift 2 ;;
      --with-legacy) legacy_mode=with; shift ;;
      --check-legacy-absent) legacy_mode=check_absent; shift ;;
      *) die "Unknown acquire option: $1" 1 ;;
    esac
  done

  require_deploy_dir

  if [[ -e $SHARED_LOCK/degraded ]]; then
    print_receipt_summary degraded "$SHARED_LOCK/degraded"
    die 'Production lock is in DEGRADED state; run verified recovery before any publish or rollback.' 2
  fi

  if ! mkdir "$SHARED_LOCK" 2>/dev/null; then
    if [[ -e $SHARED_LOCK/degraded ]]; then
      print_receipt_summary degraded "$SHARED_LOCK/degraded"
      die 'Production lock is in DEGRADED state; run verified recovery before any publish or rollback.' 2
    fi
    print_receipt_summary active-owner "$SHARED_LOCK/owner"
    die 'Another publication, rollback, or runtime operation owns the shared lock; do not remove it automatically.' 1
  fi

  token=$(generate_token) || { rmdir "$SHARED_LOCK" 2>/dev/null || true; die 'Failed to generate lock ownership token.' 1; }
  host_name=$(hostname 2>/dev/null || printf 'unknown')
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  local legacy_flag=0
  if [[ $legacy_mode == with ]]; then legacy_flag=1; fi
  content=$(printf 'token=%s\nholder=%s\nlegacy_lock_held=%s\npid=%s\nhost=%s\nstarted_at=%s\ntarget=%s\nprevious=%s\n' \
    "$token" "$(sanitize_field "$holder")" "$legacy_flag" "$(sanitize_field "$caller_pid")" \
    "$(sanitize_field "$host_name")" "$now" "$(sanitize_field "$target")" "$(sanitize_field "$previous")")

  # Whoever creates the receipt owns the lock. The mkdir above does not prove it:
  # the one in Ubuntu 26.04 (uutils) also says yes to the second of two that
  # arrive at once. noclobber creates the file in bash itself, for one only.
  if ! (set -o noclobber; : > "$SHARED_LOCK/owner") 2>/dev/null; then
    rmdir "$SHARED_LOCK" 2>/dev/null || true
    die 'Another publication, rollback, or runtime operation owns the shared lock; do not remove it automatically.' 1
  fi
  if ! write_receipt "$SHARED_LOCK/owner" "$content"; then
    rm -f "$SHARED_LOCK/owner"
    rmdir "$SHARED_LOCK" 2>/dev/null || true
    die 'Failed to persist lock owner receipt.' 1
  fi

  if [[ $legacy_mode == with ]]; then
    if ! mkdir "$LEGACY_LOCK" 2>/dev/null; then
      cleanup_own_shared_lock "$token" || true
      die 'Legacy publication lock (/tmp/siragpt-publish.lock) is already held; do not remove it automatically.' 1
    fi
  elif [[ $legacy_mode == check_absent ]]; then
    if [[ -e $LEGACY_LOCK ]]; then
      cleanup_own_shared_lock "$token" || true
      die 'Legacy publication lock (/tmp/siragpt-publish.lock) is already held; refusing concurrent operation.' 1
    fi
  fi

  printf 'SIRAGPT_LOCK_TOKEN=%s\n' "$token"
}

cmd_verify_token() {
  local token=''
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --token) token=${2:-}; shift 2 ;;
      *) die "Unknown verify-token option: $1" 1 ;;
    esac
  done
  require_deploy_dir
  if [[ -e $SHARED_LOCK/degraded ]]; then
    print_receipt_summary degraded "$SHARED_LOCK/degraded"
    die 'Shared lock is in DEGRADED state.' 2
  fi
  verify_owner_token "$token" || die 'Shared lock token is missing, invalid, or does not match active owner.' 1
}

cmd_mark_degraded() {
  local token='' holder=unknown phase=unknown reason=unspecified target=none previous=none backup=none now content
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --token) token=${2:-}; shift 2 ;;
      --holder) holder=${2:-}; shift 2 ;;
      --phase) phase=${2:-}; shift 2 ;;
      --reason) reason=${2:-}; shift 2 ;;
      --target) target=${2:-}; shift 2 ;;
      --previous) previous=${2:-}; shift 2 ;;
      --backup) backup=${2:-}; shift 2 ;;
      *) die "Unknown mark-degraded option: $1" 1 ;;
    esac
  done
  require_deploy_dir
  verify_owner_token "$token" || die 'Cannot mark degraded without matching active owner token.' 2
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  content=$(printf 'status=degraded\nholder=%s\nphase=%s\nreason=%s\ntarget=%s\nprevious=%s\nbackup=%s\ntimestamp=%s\n' \
    "$(sanitize_field "$holder")" "$(sanitize_field "$phase")" "$(sanitize_field "$reason")" \
    "$(sanitize_field "$target")" "$(sanitize_field "$previous")" "$(sanitize_field "$backup")" "$now")
  write_receipt "$SHARED_LOCK/degraded" "$content" || die 'Failed to write degraded lock receipt.' 2
}

cmd_clear_in_progress_degraded() {
  local token='' expected_reason='' actual_reason=''
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --token) token=${2:-}; shift 2 ;;
      --expected-reason) expected_reason=${2:-}; shift 2 ;;
      *) die "Unknown clear-in-progress-degraded option: $1" 1 ;;
    esac
  done
  require_deploy_dir
  [[ -n $expected_reason ]] || die '--expected-reason is required.' 2
  verify_owner_token "$token" || die 'Owner token mismatch while clearing in-progress guard.' 2
  [[ -f $SHARED_LOCK/degraded && ! -L $SHARED_LOCK/degraded ]] || die 'Expected in-progress degraded marker is missing.' 2
  actual_reason=$(read_field "$SHARED_LOCK/degraded" reason || true)
  [[ $actual_reason == "$expected_reason" ]] || die "Refusing to clear degraded marker with unexpected reason: ${actual_reason:-empty}" 2
  rm -f "$SHARED_LOCK/degraded" || die 'Failed to remove in-progress degraded marker.' 2
}

cmd_release() {
  local token='' with_legacy=0 status=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --token) token=${2:-}; shift 2 ;;
      --with-legacy) with_legacy=1; shift ;;
      *) die "Unknown release option: $1" 1 ;;
    esac
  done
  require_deploy_dir
  if [[ -e $SHARED_LOCK/degraded ]]; then
    print_receipt_summary degraded "$SHARED_LOCK/degraded"
    die 'CRITICAL: refusing to release lock while DEGRADED state is present; run verified recovery.' 2
  fi
  verify_owner_token "$token" || die 'Refusing to release lock: ownership token mismatch or lock absent.' 2

  if [[ $with_legacy == 1 ]]; then
    if [[ ! -d $LEGACY_LOCK || -L $LEGACY_LOCK ]]; then
      err 'Expected legacy lock directory is missing or unsafe during release.'
      status=2
    else
      rmdir "$LEGACY_LOCK" || status=2
    fi
  fi

  # Re-verify degraded did not appear before removing owner/lock.
  if [[ -e $SHARED_LOCK/degraded ]]; then
    print_receipt_summary degraded "$SHARED_LOCK/degraded"
    die 'CRITICAL: degraded receipt appeared during release; retaining shared lock.' 2
  fi
  rm -f "$SHARED_LOCK/owner" || status=2
  rmdir "$SHARED_LOCK" || status=2
  exit "$status"
}

cmd_wait_unlocked() {
  local max_attempts=60 interval=10 attempt
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --max-attempts) max_attempts=${2:-}; shift 2 ;;
      --interval-seconds) interval=${2:-}; shift 2 ;;
      *) die "Unknown wait-unlocked option: $1" 1 ;;
    esac
  done
  [[ $max_attempts =~ ^[0-9]+$ && $interval =~ ^[0-9]+$ ]] || die 'max-attempts and interval-seconds must be integers.' 1
  require_deploy_dir

  for ((attempt = 0; attempt < max_attempts; attempt++)); do
    if [[ -e $SHARED_LOCK/degraded ]]; then
      print_receipt_summary degraded "$SHARED_LOCK/degraded"
      die 'Production lock is in DEGRADED state; refusing read/backup against unverified state.' 2
    fi
    if [[ ! -e $SHARED_LOCK && ! -e $LEGACY_LOCK ]]; then
      return 0
    fi
    sleep "$interval"
  done

  if [[ -e $SHARED_LOCK/degraded ]]; then
    print_receipt_summary degraded "$SHARED_LOCK/degraded"
    die 'Production lock entered DEGRADED state while waiting.' 2
  fi
  if [[ -e $SHARED_LOCK || -e $LEGACY_LOCK ]]; then
    print_receipt_summary active-owner "$SHARED_LOCK/owner"
    die 'A publication or rollback still holds the lock after waiting.' 1
  fi
}

cmd_status() {
  require_deploy_dir
  if [[ -e $SHARED_LOCK/degraded ]]; then
    printf 'state=degraded\n'
    print_receipt_summary degraded "$SHARED_LOCK/degraded"
    exit 2
  fi
  if [[ -e $SHARED_LOCK || -e $LEGACY_LOCK ]]; then
    printf 'state=locked shared=%s legacy=%s\n' \
      "$([[ -e $SHARED_LOCK ]] && echo present || echo absent)" \
      "$([[ -e $LEGACY_LOCK ]] && echo present || echo absent)"
    print_receipt_summary active-owner "$SHARED_LOCK/owner"
    exit 1
  fi
  printf 'state=unlocked\n'
}

check_service_healthy() {
  local compose_file=$1 env_file=$2 service=$3 id state
  id=$(docker compose -p iliagpt -f "$compose_file" --env-file "$env_file" ps -q "$service") || return 1
  [[ -n $id && $id != *$'\n'* ]] || return 1
  state=$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$id") || return 1
  [[ $state == 'running healthy' ]]
}

cmd_recover() {
  local expected_commit='' expected_doc_sandbox='' expected_preserve_sha='' expected_catalog_sha=''
  local require_sandbox='' require_runner=''
  local env_commit backend_id actual_sandbox actual_preserve cstate
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --verify-commit) expected_commit=${2:-}; shift 2 ;;
      --expected-doc-sandbox-image) expected_doc_sandbox=${2:-}; shift 2 ;;
      --expected-preserve-sha) expected_preserve_sha=${2:-}; shift 2 ;;
      --expected-catalog-sha) expected_catalog_sha=${2:-}; shift 2 ;;
      --require-sandbox-container) require_sandbox=${2:-}; shift 2 ;;
      --require-runner-container) require_runner=${2:-}; shift 2 ;;
      *) die "Unknown recover option: $1" 2 ;;
    esac
  done

  require_deploy_dir
  [[ $expected_commit =~ ^[0-9a-f]{40}$ ]] || die '--verify-commit requires a full 40-char lowercase SHA.' 2
  [[ -d $SHARED_LOCK && ! -L $SHARED_LOCK ]] || die 'Shared lock directory is absent; nothing to recover.' 1
  [[ -f $DEPLOY/.env && ! -L $DEPLOY/.env && -f $DEPLOY/compose.yaml && ! -L $DEPLOY/compose.yaml ]] \
    || die 'Deployment .env or compose.yaml is missing or unsafe.' 2

  # 1. Verify .env release commit matches expected commit (without printing .env).
  env_commit=$(awk -F= '/^[[:space:]]*(export[[:space:]]+)?GIT_COMMIT[[:space:]]*=/ {
    v=$0; sub(/^[^=]*=/, "", v); gsub(/^[[:space:]]+|[[:space:]]+$/, "", v); print v; c++
  } END { if (c != 1) exit 1 }' "$DEPLOY/.env") || die 'Failed to read unique GIT_COMMIT from deployment .env.' 2
  [[ $env_commit == "$expected_commit" ]] || die "Deployment .env GIT_COMMIT ($env_commit) does not match --verify-commit ($expected_commit)." 2

  # 2. Verify runner, backend, frontend services are single-container running healthy.
  local svc
  for svc in runner backend frontend; do
    check_service_healthy "$DEPLOY/compose.yaml" "$DEPLOY/.env" "$svc" \
      || die "Compose service '$svc' is not running healthy; retaining degraded lock." 2
  done

  # 3. Verify optional companion containers (e.g. siragpt-sandbox, siragpt-github-runner) are running.
  if [[ -n $require_sandbox ]]; then
    cstate=$(docker inspect --format '{{.State.Status}}' "$require_sandbox") || die "Could not inspect sandbox container '$require_sandbox'." 2
    [[ $cstate == running ]] || die "Sandbox container '$require_sandbox' is '$cstate', not running." 2
  fi
  if [[ -n $require_runner ]]; then
    cstate=$(docker inspect --format '{{.State.Status}}' "$require_runner") || die "Could not inspect runner container '$require_runner'." 2
    [[ $cstate == running ]] || die "Runner container '$require_runner' is '$cstate', not running." 2
  fi

  # 4. Verify live HTTP /api/version and /api/health/ready via backend node (same probe as publish-reviewed.sh).
  backend_id=$(docker compose -p iliagpt -f "$DEPLOY/compose.yaml" --env-file "$DEPLOY/.env" ps -q backend) || die 'Could not identify backend container.' 2
  [[ -n $backend_id && $backend_id != *$'\n'* ]] || die 'Expected a single live backend container.' 2

  curl --fail --silent --show-error --connect-timeout 5 --max-time 15 -H 'Cache-Control: no-cache' "$ORIGIN/api/version" |
    docker exec -i "$backend_id" node -e 'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>{try{if(JSON.parse(s).commit!==process.argv[1])process.exit(1)}catch{process.exit(1)}})' "$expected_commit" \
    || die 'Live /api/version commit verification failed; retaining degraded lock.' 2

  curl --fail --silent --show-error --connect-timeout 5 --max-time 15 -H 'Cache-Control: no-cache' "$ORIGIN/api/health/ready" |
    docker exec -i "$backend_id" node -e 'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>{try{const j=JSON.parse(s);if(j.status!=="healthy"||!Array.isArray(j.checks))process.exit(1);for(const n of ["database","redis","migrations"]){const c=j.checks.filter(x=>x.name===n);if(c.length!==1||c[0].status!=="healthy")process.exit(1)}if(j.checks.some(c=>c.critical&&c.status!=="healthy"))process.exit(1)}catch{process.exit(1)}})' \
    || die 'Live /api/health/ready verification failed; retaining degraded lock.' 2

  # 5. Verify siragpt-doc-sandbox:latest digest, verify_env.py, and sira_preserve.py SHA when specified.
  if [[ -n $expected_doc_sandbox ]]; then
    [[ $expected_doc_sandbox =~ ^sha256:[0-9a-f]{64}$ ]] || die '--expected-doc-sandbox-image must be sha256:<64-hex>.' 2
    actual_sandbox=$(docker image inspect --format '{{.Id}}' siragpt-doc-sandbox:latest) || die 'Failed to inspect siragpt-doc-sandbox:latest.' 2
    [[ $actual_sandbox == "$expected_doc_sandbox" ]] || die 'siragpt-doc-sandbox:latest digest mismatch; retaining degraded lock.' 2
    docker run --rm --network none --entrypoint python3 siragpt-doc-sandbox:latest /opt/sira/verify_env.py >/dev/null \
      || die 'siragpt-doc-sandbox:latest verify_env.py failed; retaining degraded lock.' 2
  fi

  if [[ -n $expected_preserve_sha ]]; then
    [[ $expected_preserve_sha =~ ^[0-9a-f]{64}$ ]] || die '--expected-preserve-sha must be a 64-hex SHA-256.' 2
    actual_preserve=$(docker run --rm --network none --entrypoint python3 siragpt-doc-sandbox:latest -c 'import hashlib; print(hashlib.sha256(open("/opt/sira/sira_preserve.py","rb").read()).hexdigest())') \
      || die 'Failed to hash /opt/sira/sira_preserve.py inside siragpt-doc-sandbox:latest.' 2
    [[ $actual_preserve == "$expected_preserve_sha" ]] || die 'sira_preserve.py SHA-256 mismatch; retaining degraded lock.' 2
  fi

  if [[ -n $expected_catalog_sha ]]; then
    [[ $expected_catalog_sha =~ ^[0-9a-f]{64}$ ]] || die '--expected-catalog-sha must be a 64-hex SHA-256.' 2
    [[ -f $REPO/backend/scripts/verify-agent-sandbox-runtime.cjs && ! -L $REPO/backend/scripts/verify-agent-sandbox-runtime.cjs ]] \
      || die 'verify-agent-sandbox-runtime.cjs not found in REPO.' 2
    docker exec -w /app -i "$backend_id" node - "$expected_catalog_sha" < "$REPO/backend/scripts/verify-agent-sandbox-runtime.cjs" >/dev/null \
      || die 'verify-agent-sandbox-runtime.cjs probe failed; retaining degraded lock.' 2
  fi

  # 6. All live probes passed: clear known receipts and remove empty lock directories.
  if [[ -e $SHARED_LOCK/degraded ]]; then
    [[ ! -L $SHARED_LOCK/degraded ]] || die 'Degraded receipt is a symlink.' 2
    rm -f "$SHARED_LOCK/degraded" || die 'Failed to remove degraded receipt.' 2
  fi
  if [[ -e $SHARED_LOCK/mutation-state ]]; then
    [[ ! -L $SHARED_LOCK/mutation-state ]] || die 'Mutation-state receipt is a symlink.' 2
    rm -f "$SHARED_LOCK/mutation-state" || die 'Failed to remove mutation-state receipt.' 2
  fi
  if [[ -e $SHARED_LOCK/owner ]]; then
    [[ ! -L $SHARED_LOCK/owner ]] || die 'Owner receipt is a symlink.' 2
    rm -f "$SHARED_LOCK/owner" || die 'Failed to remove owner receipt.' 2
  fi
  rmdir "$SHARED_LOCK" || die 'Shared lock directory contains unexpected entries; refusing forced removal.' 2

  if [[ -d $LEGACY_LOCK && ! -L $LEGACY_LOCK ]]; then
    rmdir "$LEGACY_LOCK" || die 'Legacy lock directory is not empty; refusing forced removal.' 2
  fi

  printf '[publish-lock] Recovery verified for %s; locks released.\n' "$expected_commit"
}

subcommand=${1:-}
shift || true
case "$subcommand" in
  acquire) cmd_acquire "$@" ;;
  verify-token) cmd_verify_token "$@" ;;
  mark-degraded) cmd_mark_degraded "$@" ;;
  clear-in-progress-degraded) cmd_clear_in_progress_degraded "$@" ;;
  release) cmd_release "$@" ;;
  wait-unlocked) cmd_wait_unlocked "$@" ;;
  status) cmd_status "$@" ;;
  recover) cmd_recover "$@" ;;
  *) die 'Usage: publish-lock.sh <acquire|verify-token|mark-degraded|clear-in-progress-degraded|release|wait-unlocked|status|recover> [args]' 1 ;;
esac
