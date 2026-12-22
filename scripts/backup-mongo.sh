#!/usr/bin/env bash
# Back up the app's MongoDB database to a timestamped, verified archive.
#
#   bash scripts/backup-mongo.sh                    # manual backup (label "manual")
#   bash scripts/backup-mongo.sh --label daily      # what cron runs
#   BACKUP_LABEL=predeploy bash scripts/backup-mongo.sh   # what deploy.sh runs
#
# In order — any failure exits non-zero and deletes nothing old:
#   1. reads MONGODB_URI the way the backend does (env, else backend/.env)
#   2. mongodump --db <app db> --archive --gzip
#        → <BACKUP_DIR>/<db>_<UTC yyyymmddThhmmssZ>_<label>.archive.gz (+ .sha256)
#      inside the compose `mongo` container, or with the host's tools (Atlas/remote)
#   3. verifies it: non-empty, gzip -t, mongorestore --dryRun lists the collections
#   4. keeps the newest BACKUP_KEEP archives of this label, deletes older ones
#   5. off-site copy, if BACKUP_OFFSITE_CMD is set
# Prints the archive's path on stdout; the log goes to stderr.
#
# Settings — environment, or backup.env at the repo root (scripts/backup.env.example):
#   BACKUP_DIR=mongo-backups   (relative = from the repo root)
#   BACKUP_KEEP=14             archives kept per label (daily, predeploy, ...)
#   BACKUP_LABEL=manual        [a-z0-9-]
#   BACKUP_MIN_FREE_MB=512     refuse to start unless this much disk stays free
#   BACKUP_STOP_BACKEND=0      1 = stop the backend during the dump (exact snapshot, downtime)
#   BACKUP_OFFSITE_CMD=        shell command run with $BACKUP_FILE / $BACKUP_SHA256_FILE set
#   BACKUP_OFFSITE_TIMEOUT=3600
#   ENV_FILE=backend/.env  MONGODB_URI  MONGO_DB  MONGO_RUNNER=auto  MONGO_SERVICE=mongo
#
# Exit: 0 ok · 1 failed (no new backup) · 2 bad usage · 3 backup ok, off-site copy failed
# Runbook: docs/runbooks/backup-restore.md

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LOG_TAG=backup
# shellcheck source=lib/mongo-common.sh
. "$SCRIPT_DIR/lib/mongo-common.sh"

usage() { sed -n '2,/^$/{s/^# \{0,1\}//;p;}' "${BASH_SOURCE[0]}"; }

while (( $# )); do
  case "$1" in
    --label) (( $# >= 2 )) || usage_error "--label needs a value"; BACKUP_LABEL="$2"; shift 2 ;;
    --label=*) BACKUP_LABEL="${1#*=}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage_error "unknown argument: $1" ;;
  esac
done

cd "$REPO_DIR"
load_backup_conf
BACKUP_DIR="${BACKUP_DIR:-mongo-backups}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"
BACKUP_LABEL="${BACKUP_LABEL:-manual}"
BACKUP_MIN_FREE_MB="${BACKUP_MIN_FREE_MB:-512}"
[[ "$BACKUP_KEEP" =~ ^[1-9][0-9]*$ ]] || usage_error "BACKUP_KEEP must be a whole number >= 1 (got: $BACKUP_KEEP)"
[[ "$BACKUP_LABEL" =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]] || usage_error "label must be lowercase letters, digits and - (got: $BACKUP_LABEL)"
[[ "$BACKUP_MIN_FREE_MB" =~ ^[0-9]+$ ]] || usage_error "BACKUP_MIN_FREE_MB must be a number"

PARTIAL=""
BACKEND_STOPPED=0
start_backend() {
  if (( BACKEND_STOPPED )); then
    BACKEND_STOPPED=0
    if docker compose start backend >&2; then log "backend started again"
    else log "ERROR: could not start the backend — run: docker compose up -d backend"; fi
  fi
}
# shellcheck disable=SC2329  # invoked by the EXIT trap
on_exit() {
  local rc=$?
  start_backend
  cleanup_tool_config
  if [[ -n "$PARTIAL" ]]; then rm -f "$PARTIAL"; fi
  if (( rc != 0 && rc != 3 )); then log "FAILED (exit $rc) — no new backup; existing backups untouched"; fi
}
trap on_exit EXIT
trap 'exit 130' INT TERM

started=$SECONDS
load_mongo_uri
parse_mongo_uri
resolve_db_name

# ── backups directory ────────────────────────────────────────────────
mkdir -p "$BACKUP_DIR" 2>/dev/null || die "cannot create $BACKUP_DIR"
if [[ ! -w "$BACKUP_DIR" ]]; then
  die "$BACKUP_DIR is not writable by $(id -un). Docker creates a missing bind-mount folder as root; fix once: sudo chown $(id -un): '$BACKUP_DIR' && chmod 700 '$BACKUP_DIR'"
fi
chmod 700 "$BACKUP_DIR" 2>/dev/null || true
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"

# One backup (or restore) at a time — cron and deploy.sh may overlap.
if command -v flock >/dev/null 2>&1; then
  exec 9>"$BACKUP_DIR/.backup.lock"
  flock -n 9 || die "another backup or restore is running (lock: $BACKUP_DIR/.backup.lock)"
fi
# Leftovers of an interrupted run (we hold the lock, so none is in progress).
for f in "$BACKUP_DIR/.${APP_DB}"_*.partial; do
  if [[ -e "$f" ]]; then rm -f "$f"; fi
done

# ── disk space: the archives share a disk with the database ───────────
latest="$(list_archives "$BACKUP_DIR" "$APP_DB" | tail -n 1)"
latest_kb=0
if [[ -n "$latest" ]]; then latest_kb=$(( ($(wc -c < "$latest") + 1023) / 1024 )); fi
avail_kb="$(df -Pk "$BACKUP_DIR" | awk 'NR == 2 { print $4 }')"
if [[ "$avail_kb" =~ ^[0-9]+$ ]]; then
  need_kb=$(( BACKUP_MIN_FREE_MB * 1024 + latest_kb + latest_kb / 5 ))
  (( avail_kb >= need_kb )) || die "not enough disk: $(( avail_kb / 1024 )) MB free in $BACKUP_DIR, need $(( need_kb / 1024 )) MB (last archive + 20% + BACKUP_MIN_FREE_MB=$BACKUP_MIN_FREE_MB). Free space or lower BACKUP_KEEP."
else
  log "WARN: could not read free disk space — skipping that check"
fi

choose_runner
prepare_tool_config

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="${APP_DB}_${stamp}_${BACKUP_LABEL}.archive.gz"
final="$BACKUP_DIR/$name"
[[ ! -e "$final" ]] || die "$final already exists"
PARTIAL="$BACKUP_DIR/.$name.partial"
umask 077

# ── dump ─────────────────────────────────────────────────────────────
if [[ "${BACKUP_STOP_BACKEND:-0}" == 1 ]]; then
  log "BACKUP_STOP_BACKEND=1: stopping the backend for an exact snapshot (it is started again right after the dump)"
  docker compose stop backend >&2 || die "could not stop the backend"
  BACKEND_STOPPED=1
fi
log "dumping '$APP_DB' → $final"
if ! run_redacted tool_exec mongodump --db="$APP_DB" --archive --gzip < /dev/null > "$PARTIAL"; then
  die "mongodump failed (see the lines above)"
fi
start_backend

# ── verify ───────────────────────────────────────────────────────────
size=$(wc -c < "$PARTIAL")
(( size > 0 )) || die "mongodump wrote an empty file"
log "verifying ($(( (size + 1023) / 1024 )) KB): gzip integrity + mongorestore --dryRun"
verify_archive "$PARTIAL" "$APP_DB" || die "verification failed — the new archive was discarded"
if (( ARCHIVE_COLLECTIONS == 0 )); then
  [[ "${BACKUP_ALLOW_EMPTY:-0}" == 1 ]] \
    || die "the archive holds no collections of '$APP_DB' — wrong database? (BACKUP_ALLOW_EMPTY=1 accepts an empty one)"
  log "WARN: '$APP_DB' has no collections (BACKUP_ALLOW_EMPTY=1)"
fi
hash="$(sha256_of "$PARTIAL")"
mv -f "$PARTIAL" "$final"
PARTIAL=""
printf '%s  %s\n' "$hash" "$name" > "$final.sha256"
log "OK: $name — $ARCHIVE_COLLECTIONS collections, $(( (size + 1023) / 1024 )) KB, sha256 ${hash:0:16}…, $(( SECONDS - started ))s"

# ── retention (only after a verified new archive exists) ─────────────
mapfile -t mine < <(list_archives "$BACKUP_DIR" "$APP_DB" "$BACKUP_LABEL")
excess=$(( ${#mine[@]} - BACKUP_KEEP ))
for (( i = 0; i < excess; i++ )); do
  log "retention: deleting ${mine[i]##*/}"
  rm -f -- "${mine[i]}" "${mine[i]}.sha256"
done
log "retention: keeping $(( ${#mine[@]} - (excess > 0 ? excess : 0) )) '$BACKUP_LABEL' archive(s) (BACKUP_KEEP=$BACKUP_KEEP)"

# ── off-site copy (optional) ─────────────────────────────────────────
rc=0
if [[ -n "${BACKUP_OFFSITE_CMD:-}" ]]; then
  log "off-site copy: running BACKUP_OFFSITE_CMD"
  export BACKUP_FILE="$final" BACKUP_SHA256_FILE="$final.sha256"
  limit=()
  if command -v timeout >/dev/null 2>&1; then limit=(timeout "${BACKUP_OFFSITE_TIMEOUT:-3600}"); fi
  if run_redacted ${limit[@]+"${limit[@]}"} bash -c "$BACKUP_OFFSITE_CMD" >&2; then
    log "off-site copy: done"
  else
    rc=3
    log "ERROR: off-site copy FAILED — the local backup is fine: $final"
  fi
fi

printf '%s\n' "$final"
exit "$rc"
