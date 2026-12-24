#!/usr/bin/env bash
# Reviewed Lenovo-only release. Invoke with: <approved target SHA> <expected live SHA>.
# No migrations, DNS changes, gateway recreation, pruning or checkout replacement.
set -Eeuo pipefail
umask 077
export LC_ALL=C
REPO=/home/user/SiraGPT-APP
DEPLOY=/home/user/deployments/iliagpt
LOCK=/tmp/siragpt-publish.lock
SHARED_LOCK="$DEPLOY/.siragpt-publish.lock"
ORIGIN=https://siragpt.com
exec 3>&1
SHARED_LOCK_OWNED=0; LOCK_OWNED=0; DEGRADED_GUARD_WRITTEN=0; LOCK_TOKEN=''
release_shared_lock_if_owned() {
  if [[ ${SHARED_LOCK_OWNED:-0} == 1 && -n ${SHARED_LOCK:-} && ! -L $SHARED_LOCK && ! -e $SHARED_LOCK/degraded ]]; then
    rm -f "$SHARED_LOCK/owner" && rmdir "$SHARED_LOCK" || return 1
    SHARED_LOCK_OWNED=0
  fi
}
die() {
  if [[ ${LOCK_OWNED:-0} == 0 ]]; then release_shared_lock_if_owned || true; fi
  printf '[publish] %s\n' "$1" >&3
  exit "${2:-1}"
}
[[ $# == 2 && $1 =~ ^[0-9a-f]{40}$ && $2 =~ ^[0-9a-f]{40}$ ]] || die 'Two full lowercase commit SHAs are required.'
TARGET=$1; PREVIOUS=$2
[[ $TARGET != "$PREVIOUS" ]] || die 'Target is already the expected live release.'
[[ -d $REPO && -d $DEPLOY && ! -L $REPO && ! -L $DEPLOY ]] || die 'Unexpected Lenovo paths.'
[[ ! -L $SHARED_LOCK && ! -L $LOCK ]] || die 'Lock path must not be a symbolic link.' 2
if [[ -n ${SIRAGPT_LOCK_TOKEN:-} ]]; then
  [[ $SIRAGPT_LOCK_TOKEN =~ ^[0-9a-f]{32,64}$ ]] || die 'Inherited shared lock token is invalid.' 1
  [[ -d $SHARED_LOCK && ! -L $SHARED_LOCK ]] || die 'Inherited shared lock directory is absent.' 1
  [[ ! -e $SHARED_LOCK/degraded ]] || die 'Production lock is in DEGRADED state; run verified recovery before publishing.' 2
  [[ -f $SHARED_LOCK/owner && ! -L $SHARED_LOCK/owner ]] || die 'Shared lock owner receipt is missing.' 1
  owner_token=$(awk -F= '$1=="token"{sub(/^[^=]*=/,"");print;exit}' "$SHARED_LOCK/owner") || die 'Failed to read shared lock owner receipt.' 1
  [[ $owner_token == "$SIRAGPT_LOCK_TOKEN" ]] || die 'Inherited shared lock token does not match active owner.' 1
  LOCK_TOKEN=$SIRAGPT_LOCK_TOKEN
  SHARED_LOCK_OWNED=0
else
  [[ ! -e $SHARED_LOCK/degraded ]] || die 'Production lock is in DEGRADED state; run verified recovery before publishing.' 2
  if ! mkdir "$SHARED_LOCK" 2>/dev/null; then
    [[ ! -e $SHARED_LOCK/degraded ]] || die 'Production lock is in DEGRADED state; run verified recovery before publishing.' 2
    die 'Another publication or rollback owns the shared lock; do not remove it automatically.' 1
  fi
  LOCK_TOKEN=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \t\r\n') || { rmdir "$SHARED_LOCK" 2>/dev/null || true; die 'Failed to generate lock ownership token.' 1; }
  [[ $LOCK_TOKEN =~ ^[0-9a-f]{32}$ ]] || { rmdir "$SHARED_LOCK" 2>/dev/null || true; die 'Invalid generated lock ownership token.' 1; }
  owner_tmp=$(mktemp "$SHARED_LOCK/.tmp.XXXXXX") || { rmdir "$SHARED_LOCK" 2>/dev/null || true; die 'Failed to allocate shared lock owner receipt.' 1; }
  if ! printf 'token=%s\nholder=publish-reviewed\npid=%s\nstarted_at=%s\ntarget=%s\nprevious=%s\n' \
       "$LOCK_TOKEN" "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$TARGET" "$PREVIOUS" > "$owner_tmp" \
     || ! chmod 600 "$owner_tmp" || ! mv "$owner_tmp" "$SHARED_LOCK/owner"; then
    rm -f "$owner_tmp"
    rmdir "$SHARED_LOCK" 2>/dev/null || true
    die 'Failed to persist shared lock owner receipt.' 1
  fi
  SHARED_LOCK_OWNED=1
fi
if [[ -n ${SIRAGPT_LOCK_TOKEN:-} && ${SIRAGPT_LEGACY_LOCK_HELD:-0} == 1 ]]; then
  owner_legacy=$(awk -F= '$1=="legacy_lock_held"{sub(/^[^=]*=/,"");print;exit}' "$SHARED_LOCK/owner") || die 'Failed to read delegated legacy lock flag from owner receipt.' 1
  [[ $owner_legacy == 1 && -d $LOCK && ! -L $LOCK ]] || die 'Delegated legacy lock receipt or directory is missing or unsafe.' 1
  LOCK_OWNED=0
else
  mkdir "$LOCK" 2>/dev/null || die 'Another publication owns the lock; do not remove it automatically.'
  LOCK_OWNED=1
fi
ACTIVATED=0; ENV_CHANGED=0; BACKUP=''; LOG=/dev/null
COMPOSE=(docker compose -p iliagpt -f "$DEPLOY/compose.yaml" --env-file "$DEPLOY/.env")
checkout_clean() {
  local changes head
  head=$(git rev-parse HEAD) && changes=$(git status --porcelain) || return 1
  [[ $head == "$TARGET" && -z $changes ]]
}

# Rewrite only release metadata, preserving all other current environment keys.
write_release_keys() {
  local temporary
  temporary=$(mktemp "$DEPLOY/.env.release.XXXXXX") || return 1
  awk 'FILENAME == ARGV[1] { split($0,a,"="); values[a[1]]=$0; next }
    /^[[:space:]]*(export[[:space:]]+)?(GIT_COMMIT|SIRAGPT_VERSION)[[:space:]]*=/ {
      key=$0; sub(/^[[:space:]]*(export[[:space:]]+)?/,"",key); sub(/[[:space:]]*=.*/,"",key);
      if (!seen[key]++ && key in values) print values[key]; next }
    { print } END { if (!seen["GIT_COMMIT"]) print values["GIT_COMMIT"];
      if (!seen["SIRAGPT_VERSION"]) print values["SIRAGPT_VERSION"] }' "$1" "$DEPLOY/.env" > "$temporary" || return 1
  chmod 600 "$temporary" && mv "$temporary" "$DEPLOY/.env"
}
healthy() {
  local service id
  if [[ $# == 0 ]]; then set -- runner backend frontend; fi
  for service in "$@"; do
    id=$("${COMPOSE[@]}" ps -q "$service") || return 1
    [[ -n $id && $id != *$'\n'* ]] || return 1
    [[ $(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$id") == 'running healthy' ]] || return 1
  done
}
wait_services() {
  local attempt
  for ((attempt=0; attempt<24; attempt++)); do
    if healthy "$@"; then return 0; fi
    sleep 5
  done
  return 1
}
http_release() {
  local backend
  backend=$("${COMPOSE[@]}" ps -q backend) || return 1
  [[ -n $backend && $backend != *$'\n'* ]] || return 1
  curl --fail --silent --show-error --connect-timeout 5 --max-time 15 -H 'Cache-Control: no-cache' "$ORIGIN/api/version" |
    docker exec -i "$backend" node -e 'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>{try{if(JSON.parse(s).commit!==process.argv[1])process.exit(1)}catch{process.exit(1)}})' "$1" || return 1
  curl --fail --silent --show-error --connect-timeout 5 --max-time 15 -H 'Cache-Control: no-cache' "$ORIGIN/api/health/ready" |
    docker exec -i "$backend" node -e 'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>{try{const j=JSON.parse(s);if(j.status!=="healthy"||!Array.isArray(j.checks))process.exit(1);for(const n of ["database","redis","migrations"]){const c=j.checks.filter(x=>x.name===n);if(c.length!==1||c[0].status!=="healthy")process.exit(1)}if(j.checks.some(c=>c.critical&&c.status!=="healthy"))process.exit(1)}catch{process.exit(1)}})'
}
wait_release() {
  local attempt
  for ((attempt=0; attempt<24; attempt++)); do
    if healthy && http_release "$1"; then return 0; fi
    sleep 5
  done
  return 1
}
finish() {
  local status=$? rollback_ok=1 critical_degraded=0 degraded_tmp='' actual_reason=''
  trap - EXIT INT TERM HUP
  set +e
  if [[ $status != 0 ]]; then
    if [[ $ENV_CHANGED == 1 ]]; then write_release_keys "$BACKUP/release.keys" || rollback_ok=0; fi
    if [[ $ACTIVATED == 1 ]]; then
      # Shell exports override .env in Compose, so remove ONLY our two exports.
      unset GIT_COMMIT SIRAGPT_VERSION
      if "${COMPOSE[@]}" -f "$BACKUP/rollback.yaml" up -d --no-deps --no-build --pull never runner frontend && wait_services runner frontend; then
        "${COMPOSE[@]}" -f "$BACKUP/rollback.yaml" up -d --no-deps --no-build --pull never backend && wait_release "$PREVIOUS" || rollback_ok=0
      else rollback_ok=0; fi
      if [[ $rollback_ok == 1 ]]; then printf '[publish] Failed; previous release restored and verified.\n' >&3;
      else printf '[publish] CRITICAL: rollback verification failed; manual recovery required.\n' >&3; critical_degraded=1; status=2; fi
    elif [[ $rollback_ok != 1 ]]; then printf '[publish] CRITICAL: release metadata restoration failed.\n' >&3; critical_degraded=1; status=2;
    else printf '[publish] Stopped before activation.\n' >&3; fi
  fi
  if [[ $critical_degraded == 1 ]]; then
    if [[ -n ${SHARED_LOCK:-} && -d ${SHARED_LOCK:-} && ! -L ${SHARED_LOCK:-} ]]; then
      degraded_tmp=$(mktemp "$SHARED_LOCK/.tmp.XXXXXX") && \
        printf 'status=degraded\nholder=publish-reviewed\nphase=finish\nreason=rollback_or_metadata_verification_failed\ntarget=%s\nprevious=%s\nbackup=%s\npid=%s\ntimestamp=%s\n' \
          "${TARGET:-unknown}" "${PREVIOUS:-unknown}" "${BACKUP:-unknown}" "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$degraded_tmp" && \
        chmod 600 "$degraded_tmp" && mv "$degraded_tmp" "$SHARED_LOCK/degraded" || rm -f "${degraded_tmp:-}"
    fi
    printf '[publish] CRITICAL: retaining publication locks in DEGRADED state until verified recovery.\n' >&3
  else
    if [[ ${DEGRADED_GUARD_WRITTEN:-0} == 1 && -n ${SHARED_LOCK:-} && -f ${SHARED_LOCK:-}/degraded && ! -L ${SHARED_LOCK:-}/degraded ]]; then
      actual_reason=$(awk -F= '$1=="reason"{sub(/^[^=]*=/,"");print;exit}' "$SHARED_LOCK/degraded" 2>/dev/null)
      if [[ $actual_reason == activation_in_progress ]]; then
        rm -f "$SHARED_LOCK/degraded" || status=2
      else
        status=2
      fi
    fi
    if [[ $status != 2 && ( -z ${SHARED_LOCK:-} || ! -e ${SHARED_LOCK:-}/degraded ) ]]; then
      if [[ ${LOCK_OWNED:-0} == 1 ]]; then rmdir "$LOCK" || status=2; fi
      if [[ ${SHARED_LOCK_OWNED:-0} == 1 && -n ${SHARED_LOCK:-} && ! -L ${SHARED_LOCK:-} ]]; then
        rm -f "$SHARED_LOCK/owner" && rmdir "$SHARED_LOCK" || status=2
      fi
    else
      status=2
      printf '[publish] CRITICAL: retaining publication locks because degraded marker persists.\n' >&3
    fi
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
[[ ! -L $DEPLOY/backups ]] || die 'Backup directory must not be a symbolic link.'
mkdir -p "$DEPLOY/backups"
BACKUP=$(mktemp -d "$DEPLOY/backups/reviewed-${TARGET:0:12}-XXXXXX")
LOG="$BACKUP/publish.log"
touch "$LOG"; chmod 600 "$LOG"
# Command output may contain credentials: never replay it to the terminal.
exec >> "$LOG" 2>&1
printf '[publish] Private evidence: %s\n' "$BACKUP" >&3
for file in .env compose.yaml Caddyfile; do
  [[ -f $DEPLOY/$file && ! -L $DEPLOY/$file ]] || die 'Deployment configuration is missing or unsafe.'
done
cd "$REPO"
git fetch --no-tags origin production-main
checkout_clean || die 'Checkout must be clean and already at the approved target.'
git merge-base --is-ancestor "$TARGET" refs/remotes/origin/production-main || die 'Target is not in production-main.'
git merge-base --is-ancestor "$PREVIOUS" "$TARGET" || die 'Expected live release is not an ancestor of the target.'
schema_changes=$(git diff --name-only "$PREVIOUS" "$TARGET" -- ':(glob)**/migrations/**' ':(glob)**/schema.prisma' ':(glob)**/schema.sql' ':(glob)**/drizzle/**')
[[ -z $schema_changes ]] || die 'Schema or migration changes require a separate reviewed release.'
"${COMPOSE[@]}" config -q
healthy && http_release "$PREVIOUS" || die 'Live release or container health differs from the approved baseline.'
for file in .env compose.yaml Caddyfile; do cp "$DEPLOY/$file" "$BACKUP/$file"; chmod 600 "$BACKUP/$file"; done
grep -E '^(GIT_COMMIT|SIRAGPT_VERSION)=' "$DEPLOY/.env" > "$BACKUP/release.keys" || true
awk -F= '$1=="GIT_COMMIT"{g++} $1=="SIRAGPT_VERSION"{v++} END{exit !(g==1 && v==1)}' "$BACKUP/release.keys" || die 'Both unique existing release metadata keys are required.'
"${COMPOSE[@]}" exec -T db sh -c 'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' | gzip -c > "$BACKUP/database.dump.gz"
gzip -t "$BACKUP/database.dump.gz"
# pg_restore --list can exit after the TOC, before gzip finishes a large archive.
# Drain the same exec stdin without masking restore, drain or producer failures.
gzip -dc "$BACKUP/database.dump.gz" | "${COMPOSE[@]}" exec -T db sh -c 'status=0; pg_restore --list || status=$?; cat >/dev/null || exit 1; exit "$status"' > "$BACKUP/database-contents.txt"
printf 'services:\n' > "$BACKUP/rollback.yaml"
for service in runner backend frontend; do
  id=$("${COMPOSE[@]}" ps -q "$service")
  image=$(docker inspect --format '{{.Image}}' "$id")
  [[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || die 'Running image identity cannot be verified.'
  tag="iliagpt-$service:rollback-${BACKUP##*/}"
  docker image tag "$image" "$tag"
  printf '%s %s\n' "$service" "$image" >> "$BACKUP/rollback.images"
  printf '  %s:\n    image: %s\n    pull_policy: never\n' "$service" "$tag" >> "$BACKUP/rollback.yaml"
done
export GIT_COMMIT="$TARGET" SIRAGPT_VERSION="reviewed-${TARGET:0:12}-${BACKUP##*-}"
printf 'GIT_COMMIT=%s\nSIRAGPT_VERSION=%s\n' "$GIT_COMMIT" "$SIRAGPT_VERSION" > "$BACKUP/target.keys"
printf '[publish] Building runner, backend and frontend.\n' >&3
"${COMPOSE[@]}" build runner backend frontend
backend=$("${COMPOSE[@]}" ps -q backend)
candidate=$("${COMPOSE[@]}" config --format json | docker exec -i "$backend" node -e 'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>{try{const i=JSON.parse(s).services.backend.image;if(i!=="iliagpt-backend:"+process.argv[1])process.exit(1);process.stdout.write(i)}catch{process.exit(1)}})' "$SIRAGPT_VERSION")
docker run --rm --network none --entrypoint node "$candidate" scripts/image-size-security-patch.cjs --verify
# Refuse a concurrent publication/config edit after a potentially long build.
checkout_clean || die 'Checkout changed during the build.'
cmp -s "$DEPLOY/compose.yaml" "$BACKUP/compose.yaml" && cmp -s "$DEPLOY/Caddyfile" "$BACKUP/Caddyfile" || die 'Deployment configuration changed during the build.'
healthy && http_release "$PREVIOUS" || die 'Live release changed during the build.'
while read -r service expected_image; do
  id=$("${COMPOSE[@]}" ps -q "$service")
  [[ $(docker inspect --format '{{.Image}}' "$id") == "$expected_image" ]] || die 'Running image changed during the build.'
done < "$BACKUP/rollback.images"
grep -E '^(GIT_COMMIT|SIRAGPT_VERSION)=' "$DEPLOY/.env" > "$BACKUP/preactivation.keys" || true
cmp -s "$BACKUP/release.keys" "$BACKUP/preactivation.keys" || die 'Release metadata changed during the build.'
if [[ -d $SHARED_LOCK && ! -L $SHARED_LOCK ]]; then
  degraded_tmp=$(mktemp "$SHARED_LOCK/.tmp.XXXXXX") || die 'Failed to allocate activation crash-guard.'
  if ! printf 'status=degraded\nholder=publish-reviewed\nphase=activation_in_progress\nreason=activation_in_progress\ntarget=%s\nprevious=%s\nbackup=%s\npid=%s\ntimestamp=%s\n' \
       "$TARGET" "$PREVIOUS" "$BACKUP" "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$degraded_tmp" \
     || ! chmod 600 "$degraded_tmp" || ! mv "$degraded_tmp" "$SHARED_LOCK/degraded"; then
    rm -f "$degraded_tmp"
    die 'Failed to persist activation crash-guard.'
  fi
  DEGRADED_GUARD_WRITTEN=1
fi
ENV_CHANGED=1
write_release_keys "$BACKUP/target.keys"
ACTIVATED=1
"${COMPOSE[@]}" up -d --no-deps --no-build --pull never runner frontend
wait_services runner frontend || die 'Runner or frontend did not become healthy; backend activation withheld.'
"${COMPOSE[@]}" up -d --no-deps --no-build --pull never backend
wait_release "$TARGET" || die 'Target health or public release verification failed.'
[[ ! -L $DEPLOY/releases.log && ( ! -e $DEPLOY/releases.log || -f $DEPLOY/releases.log ) ]] || die 'Release journal path is unsafe.'
printf '%s target=%s previous=%s version=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$TARGET" "$PREVIOUS" "$SIRAGPT_VERSION" >> "$DEPLOY/releases.log"
chmod 600 "$DEPLOY/releases.log"
printf '[publish] Target release healthy and verified.\n' >&3
