# shellcheck shell=bash
# Shared by scripts/backup-mongo.sh and scripts/restore-mongo.sh — sourced,
# never run. The caller sets `set -euo pipefail`, REPO_DIR and LOG_TAG, and
# has already cd'd to REPO_DIR (docker compose needs the project directory).
#
# The Mongo URI comes from where the backend gets it: MONGODB_URI in the
# environment, else the MONGODB_URI= line of $ENV_FILE (backend/.env, the
# backend container's env_file). Compose Mongo and Atlas both work.
#
# Where mongodump / mongorestore run (MONGO_RUNNER):
#   compose  inside the compose `mongo` container (docker compose exec -T).
#            Needed when the URI's host is `mongo` / `fx-mongo`: that name
#            only resolves on the compose network. The mongo:7 image ships
#            the tools, and can reach Atlas too.
#   local    the host's own MongoDB Database Tools (100.x).
#   auto     (default) compose for a compose host; else local when the tools
#            are installed; else compose.
#
# Credentials stay off every command line and out of the log: the URI
# reaches the tools through a --config file (mode 600, deleted on exit), and
# tool output passes through redact_stream.

export LC_ALL=C   # stable glob/sort order: archive names sort by time

MONGO_SERVICE="${MONGO_SERVICE:-mongo}"
MONGO_RUNNER="${MONGO_RUNNER:-auto}"

log() { printf '%s [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${LOG_TAG:-mongo}" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
usage_error() { log "ERROR: $*"; log "run with --help for usage"; exit 2; }

# sed -u (unbuffered) keeps long tool output flowing line by line where supported.
if sed -u '' </dev/null >/dev/null 2>&1; then SED_UNBUFFERED=(-u); else SED_UNBUFFERED=(); fi

# Hide user:password of any mongodb:// URI in a stream.
redact_stream() {
  sed ${SED_UNBUFFERED[@]+"${SED_UNBUFFERED[@]}"} -E 's#(mongodb(\+srv)?://)[^@/[:space:]]+@#\1***:***@#g'
}

# run_redacted CMD... — runs CMD with its stderr redacted onto our stderr
# (and appended to $REDACT_TEE when set); stdout untouched. Returns CMD's status.
REDACT_TEE=""
run_redacted() {
  local status=0
  {
    if [[ -n "$REDACT_TEE" ]]; then
      if "$@" 2>&1 1>&3 3>&- | redact_stream | tee -a "$REDACT_TEE" >&2; then status=0; else status=${PIPESTATUS[0]}; [[ $status -ne 0 ]] || status=1; fi
    else
      if "$@" 2>&1 1>&3 3>&- | redact_stream >&2; then status=0; else status=${PIPESTATUS[0]}; [[ $status -ne 0 ]] || status=1; fi
    fi
  } 3>&1
  return "$status"
}

# Settings file (optional): $BACKUP_CONF, default backup.env at the repo root
# (gitignored; see scripts/backup.env.example). Variables already set in the
# environment — or on the command line — win over the file.
BACKUP_SETTINGS=(BACKUP_DIR BACKUP_KEEP BACKUP_LABEL BACKUP_MIN_FREE_MB BACKUP_STOP_BACKEND
  BACKUP_ALLOW_EMPTY BACKUP_OFFSITE_CMD BACKUP_OFFSITE_TIMEOUT ENV_FILE MONGODB_URI MONGO_DB
  MONGO_RUNNER MONGO_SERVICE)
load_backup_conf() {
  local file="${BACKUP_CONF:-$REPO_DIR/backup.env}" v
  [[ -f "$file" ]] || return 0
  local -A keep=()
  for v in "${BACKUP_SETTINGS[@]}"; do
    if [[ -v $v ]]; then keep[$v]="${!v}"; fi
  done
  set -a
  # shellcheck disable=SC1090
  . "$file"
  set +a
  for v in "${!keep[@]}"; do printf -v "$v" '%s' "${keep[$v]}"; done
  log "settings: $file"
}

# KEY's value in a dotenv-style file, without sourcing it (last occurrence;
# handles `export `, quotes, CRLF and a trailing ` # comment`).
read_env_value() {
  local key="$1" file="$2" line val
  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=" "$file" | tail -n 1)" || return 1
  val="${line#*=}"
  val="${val%$'\r'}"
  val="${val#"${val%%[![:space:]]*}"}"
  case "$val" in
    \"*) val="${val#\"}"; val="${val%%\"*}" ;;
    \'*) val="${val#\'}"; val="${val%%\'*}" ;;
    *)   val="${val%%[[:space:]]#*}"; val="${val%"${val##*[![:space:]]}"}" ;;
  esac
  printf '%s' "$val"
}

load_mongo_uri() {
  ENV_FILE="${ENV_FILE:-backend/.env}"
  if [[ -n "${MONGODB_URI:-}" ]]; then
    MONGO_URI_SOURCE="the environment (MONGODB_URI)"
    return 0
  fi
  [[ -r "$ENV_FILE" ]] || die "MONGODB_URI is not set and $ENV_FILE is not readable"
  MONGODB_URI="$(read_env_value MONGODB_URI "$ENV_FILE")" || die "no MONGODB_URI= line in $ENV_FILE"
  [[ -n "$MONGODB_URI" ]] || die "MONGODB_URI in $ENV_FILE is empty"
  MONGO_URI_SOURCE="$ENV_FILE"
}

# Splits MONGODB_URI into MONGO_HOSTS, MONGO_URI_DB, MONGO_QUERY, MONGO_HAS_CREDS.
parse_mongo_uri() {
  local rest authority
  case "$MONGODB_URI" in
    mongodb://*)     rest="${MONGODB_URI#mongodb://}" ;;
    mongodb+srv://*) rest="${MONGODB_URI#mongodb+srv://}" ;;
    *) die "MONGODB_URI must start with mongodb:// or mongodb+srv://" ;;
  esac
  MONGO_QUERY=""
  if [[ "$rest" == *\?* ]]; then
    MONGO_QUERY="${rest#*\?}"
    rest="${rest%%\?*}"
  fi
  authority="${rest%%/*}"
  MONGO_URI_DB=""
  if [[ "$rest" == */* ]]; then MONGO_URI_DB="${rest#*/}"; fi
  MONGO_HOSTS="${authority##*@}"
  MONGO_HAS_CREDS=0
  if [[ "$authority" == *@* ]]; then MONGO_HAS_CREDS=1; fi
  [[ -n "$MONGO_HOSTS" ]] || die "MONGODB_URI has no host"
}

valid_db_name() { [[ "$1" =~ ^[A-Za-z0-9_-]{1,63}$ ]]; }

# APP_DB = the database the backend uses; TOOL_URI = the URI handed to the tools.
resolve_db_name() {
  TOOL_URI="$MONGODB_URI"
  if [[ -n "$MONGO_URI_DB" ]]; then
    if [[ -n "${MONGO_DB:-}" && "$MONGO_DB" != "$MONGO_URI_DB" ]]; then
      die "MONGO_DB=$MONGO_DB differs from the database in MONGODB_URI ($MONGO_URI_DB) — unset MONGO_DB"
    fi
    APP_DB="$MONGO_URI_DB"
  else
    [[ -n "${MONGO_DB:-}" ]] || die "MONGODB_URI names no database (the backend then uses 'test'). Set MONGO_DB=<name> to say which one."
    APP_DB="$MONGO_DB"
    # The tools treat --db as the authentication database when the URI has
    # none; the backend authenticates against admin. Pin that.
    local q_lc
    q_lc="$(printf '%s' "$MONGO_QUERY" | tr '[:upper:]' '[:lower:]')"
    if (( MONGO_HAS_CREDS )) && [[ "&$q_lc" != *"&authsource="* ]]; then
      if [[ -n "$MONGO_QUERY" ]]; then TOOL_URI+="&authSource=admin"
      elif [[ "$TOOL_URI" == */ ]]; then TOOL_URI+="?authSource=admin"
      else TOOL_URI+="/?authSource=admin"; fi
    fi
  fi
  valid_db_name "$APP_DB" || die "database name '$APP_DB' is not supported by these scripts (letters, digits, _ and - only)"
}

local_tools_ok() {
  command -v mongodump >/dev/null 2>&1 && command -v mongorestore >/dev/null 2>&1 || return 1
  local v
  v="$(mongodump --version 2>/dev/null)" || return 1
  [[ "$v" =~ version:\ 1[0-9][0-9]\. ]]   # Database Tools 100.x+ (the distro's 3.x "mongo-tools" lacks --config)
}

compose_running_services() { docker compose ps --status running --services 2>/dev/null; }

choose_runner() {
  local host="${MONGO_HOSTS%%,*}"
  host="${host%:*}"
  local compose_host=0 loopback=0
  case "$host" in
    "$MONGO_SERVICE"|fx-mongo) compose_host=1 ;;
    localhost|127.*|\[::1\]) loopback=1 ;;
  esac
  case "$MONGO_RUNNER" in
    auto)
      if (( compose_host )); then MONGO_RUNNER=compose
      elif local_tools_ok; then MONGO_RUNNER=local
      elif (( loopback )); then
        die "MONGODB_URI points at $host on this machine, but MongoDB Database Tools 100.x are not installed (the compose container would reach a different server)"
      else MONGO_RUNNER=compose; fi
      ;;
    local) local_tools_ok || die "MONGO_RUNNER=local but mongodump/mongorestore 100.x are not on PATH" ;;
    compose) ;;
    *) usage_error "MONGO_RUNNER must be auto, compose or local (got: $MONGO_RUNNER)" ;;
  esac
  if [[ "$MONGO_RUNNER" == compose ]]; then
    command -v docker >/dev/null 2>&1 || die "docker not found — needed to run the tools in the compose '$MONGO_SERVICE' container"
    local running
    running="$(compose_running_services)" || true
    grep -qx "$MONGO_SERVICE" <<<"$running" \
      || die "compose service '$MONGO_SERVICE' is not running (docker compose ps). Start it: docker compose up -d $MONGO_SERVICE"
  fi
  log "tools run: $MONGO_RUNNER (database '$APP_DB' on $MONGO_HOSTS, URI from $MONGO_URI_SOURCE)"
}

# The tools' --config file: `uri: '<TOOL_URI>'` (YAML single-quoted).
TOOL_CFG=""
HOST_CFG=""
prepare_tool_config() {
  local esc="${TOOL_URI//\'/\'\'}"
  if [[ "$MONGO_RUNNER" == compose ]]; then
    TOOL_CFG="/tmp/fx-mongo-tools.$$.$RANDOM.yaml"
    printf "uri: '%s'\n" "$esc" \
      | docker compose exec -T "$MONGO_SERVICE" sh -c 'umask 077 && cat > "$1"' sh "$TOOL_CFG" \
      || die "could not hand the connection settings to the '$MONGO_SERVICE' container"
  else
    HOST_CFG="$(umask 077 && mktemp "${TMPDIR:-/tmp}/fx-mongo-tools.XXXXXX")"
    printf "uri: '%s'\n" "$esc" > "$HOST_CFG"
    TOOL_CFG="$HOST_CFG"
  fi
}

cleanup_tool_config() {
  if [[ -n "$HOST_CFG" ]]; then rm -f "$HOST_CFG"; HOST_CFG=""; fi
  if [[ "$MONGO_RUNNER" == compose && -n "$TOOL_CFG" ]]; then
    docker compose exec -T "$MONGO_SERVICE" rm -f "$TOOL_CFG" </dev/null >/dev/null 2>&1 || true
  fi
  TOOL_CFG=""
}

# tool_exec mongodump|mongorestore ARGS... — stdin/stdout pass straight through.
tool_exec() {
  local tool="$1"; shift
  if [[ "$MONGO_RUNNER" == compose ]]; then
    docker compose exec -T "$MONGO_SERVICE" "$tool" --config="$TOOL_CFG" "$@"
  else
    "$tool" --config="$TOOL_CFG" "$@"
  fi
}

# verify_archive FILE DB [extra mongorestore args...]
# gzip integrity of the whole file, then `mongorestore --dryRun` (reads the
# archive header against the server, writes nothing). Sets ARCHIVE_COLLECTIONS
# (collections of DB in the archive) and ARCHIVE_DRYRUN_OUT.
verify_archive() {
  local file="$1" db="$2"; shift 2
  ARCHIVE_COLLECTIONS=0
  ARCHIVE_DRYRUN_OUT=""
  [[ -s "$file" ]] || { log "archive is missing or empty: $file"; return 1; }
  gzip -t "$file" 2>/dev/null || { log "archive is not a complete gzip stream (truncated or corrupt): $file"; return 1; }
  if ! ARCHIVE_DRYRUN_OUT="$(tool_exec mongorestore --archive --gzip --dryRun -v --nsInclude="${db}.*" "$@" < "$file" 2>&1)"; then
    printf '%s\n' "$ARCHIVE_DRYRUN_OUT" | redact_stream | tail -n 20 >&2
    log "mongorestore --dryRun could not read $file"
    return 1
  fi
  ARCHIVE_COLLECTIONS="$(grep -Ec "found collection [\`'\"]?${db}\." <<<"$ARCHIVE_DRYRUN_OUT" || true)"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | awk '{print $1}'
  else shasum -a 256 < "$1" | awk '{print $1}'; fi
}

# Archives this tooling wrote for DB, oldest first: <db>_<UTC time>_<label>.archive.gz
list_archives() {
  local dir="$1" db="$2" label="${3:-[a-z0-9-]+}" f base
  for f in "$dir/${db}"_*.archive.gz; do
    [[ -f "$f" ]] || continue
    base="${f##*/}"
    [[ "$base" =~ ^${db}_[0-9]{8}T[0-9]{6}Z_${label}\.archive\.gz$ ]] && printf '%s\n' "$f"
  done
  return 0
}
