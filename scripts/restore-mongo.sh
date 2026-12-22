#!/usr/bin/env bash
# Restore an archive made by scripts/backup-mongo.sh.
#
#   bash scripts/restore-mongo.sh --list
#       the archives in BACKUP_DIR, oldest first
#   bash scripts/restore-mongo.sh --yes --db trading_platform <archive>
#       → into a NEW database trading_platform_restore_<yyyymmdd_hhmmss>, for
#         inspection. Nothing the backend uses is touched.
#   bash scripts/restore-mongo.sh --yes --db trading_platform --drop --into trading_platform <archive>
#       → REAL restore over the live database: each collection in the archive
#         is dropped and replaced (collections not in it are left alone). Stop
#         the backend first (docker compose stop backend). A "prerestore"
#         backup of the current state is taken first (--no-safety-backup skips it).
#
#   --yes          required — you mean it
#   --db NAME      required — the database inside the archive (the start of its name)
#   --into NAME    restore into NAME instead of a new *_restore_* database
#   --drop         drop each collection before restoring it (only with --into)
#
# Connects with the backend's MONGODB_URI (env, else backend/.env); set
# MONGODB_URI yourself to restore onto another server. Reads the same
# settings as backup-mongo.sh (backup.env). Ends by printing the exact steps
# to point the backend at the result.
# Runbook: docs/runbooks/backup-restore.md

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LOG_TAG=restore
# shellcheck source=lib/mongo-common.sh
. "$SCRIPT_DIR/lib/mongo-common.sh"

usage() { sed -n '2,/^$/{s/^# \{0,1\}//;p;}' "${BASH_SOURCE[0]}"; }

ARCHIVE_ARG="" ARCHIVE="" SRC_DB="" INTO="" DROP=0 YES=0 SAFETY=1 LIST=0
while (( $# )); do
  case "$1" in
    --yes) YES=1; shift ;;
    --drop) DROP=1; shift ;;
    --no-safety-backup) SAFETY=0; shift ;;
    --list) LIST=1; shift ;;
    --db|--into)
      (( $# >= 2 )) || usage_error "$1 needs a database name"
      if [[ "$1" == --db ]]; then SRC_DB="$2"; else INTO="$2"; fi
      shift 2 ;;
    --db=*) SRC_DB="${1#*=}"; shift ;;
    --into=*) INTO="${1#*=}"; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) usage_error "unknown option: $1" ;;
    *) [[ -z "$ARCHIVE_ARG" ]] || usage_error "give exactly one archive"; ARCHIVE_ARG="$1"; shift ;;
  esac
done

# An archive path is relative to where you ran this from (checked before cd).
if [[ -n "$ARCHIVE_ARG" && -f "$ARCHIVE_ARG" ]]; then
  ARCHIVE="$(cd "$(dirname "$ARCHIVE_ARG")" && pwd)/$(basename "$ARCHIVE_ARG")"
fi

cd "$REPO_DIR"
load_backup_conf
BACKUP_DIR="${BACKUP_DIR:-mongo-backups}"

if (( LIST )); then
  [[ -d "$BACKUP_DIR" ]] || die "no backups directory: $BACKUP_DIR"
  n=0
  for f in "$BACKUP_DIR"/*.archive.gz; do
    [[ -f "$f" ]] || continue
    printf '%8s  %s\n' "$(du -h "$f" | cut -f1)" "$f"
    n=$(( n + 1 ))
  done
  if (( n == 0 )); then log "no archives in $BACKUP_DIR"; fi
  exit 0
fi

(( YES )) || usage_error "refusing to restore without --yes"
[[ -n "$SRC_DB" ]] || usage_error "--db <database inside the archive> is required"
[[ -n "$ARCHIVE_ARG" ]] || usage_error "which archive? (bash scripts/restore-mongo.sh --list)"
if [[ -z "$ARCHIVE" ]]; then
  [[ -f "$BACKUP_DIR/$ARCHIVE_ARG" ]] || die "no such archive: $ARCHIVE_ARG"
  ARCHIVE="$(cd "$BACKUP_DIR" && pwd)/$ARCHIVE_ARG"
fi
valid_db_name "$SRC_DB" || usage_error "--db: letters, digits, _ and - only"
if (( DROP )) && [[ -z "$INTO" ]]; then usage_error "--drop only together with an explicit --into <database>"; fi
if [[ -n "$INTO" ]]; then valid_db_name "$INTO" || usage_error "--into: letters, digits, _ and - only"; fi
case "${ARCHIVE##*/}" in
  "${SRC_DB}"_*) ;;
  *) log "WARN: the archive's name does not start with '${SRC_DB}_' — is --db right? (the dry run below decides)" ;;
esac

RUN_LOG=""
on_exit() {
  local rc=$?
  cleanup_tool_config
  if [[ -n "$RUN_LOG" ]]; then rm -f "$RUN_LOG"; fi
  if (( rc != 0 )); then log "FAILED (exit $rc)"; fi
}
trap on_exit EXIT
trap 'exit 130' INT TERM

load_mongo_uri
parse_mongo_uri
resolve_db_name   # APP_DB = the database the backend uses
TARGET="${INTO:-${SRC_DB}_restore_$(date -u +%Y%m%d_%H%M%S)}"
LIVE=0
if [[ "$TARGET" == "$APP_DB" ]]; then LIVE=1; fi

if (( LIVE )); then
  (( DROP )) || usage_error "'$TARGET' is the database the backend uses: restoring over it needs --drop (or restore into a new database and switch over — see the runbook)"
  if command -v docker >/dev/null 2>&1; then
    running="$(compose_running_services)" || true
    if grep -qx backend <<<"$running"; then
      die "the backend is running and writing to '$APP_DB'. Stop it first: docker compose stop backend"
    fi
  else
    log "WARN: docker not found — cannot check that the backend is stopped; make sure nothing writes to '$APP_DB'"
  fi
elif [[ -n "$INTO" ]] && (( ! DROP )); then
  log "WARN: no --drop — if '$TARGET' already holds data, the archive's documents are added to it (duplicates skipped)"
fi

# ── checks before anything is written ────────────────────────────────
if [[ -f "$ARCHIVE.sha256" ]]; then
  expected="$(awk '{ print $1; exit }' "$ARCHIVE.sha256")"
  [[ "$expected" == "$(sha256_of "$ARCHIVE")" ]] || die "checksum mismatch: $ARCHIVE does not match its .sha256 (corrupt or incomplete copy)"
  log "checksum OK"
else
  log "no .sha256 next to the archive — skipping the checksum check"
fi

choose_runner
prepare_tool_config
rename=()
if [[ "$TARGET" != "$SRC_DB" ]]; then rename=(--nsFrom="${SRC_DB}.*" --nsTo="${TARGET}.*"); fi
log "checking $ARCHIVE (gzip + mongorestore --dryRun)"
verify_archive "$ARCHIVE" "$SRC_DB" ${rename[@]+"${rename[@]}"} || die "the archive failed verification — nothing was restored"
(( ARCHIVE_COLLECTIONS > 0 )) || die "the archive has no collections of '$SRC_DB' — check --db (archives are named <db>_<time>_<label>.archive.gz)"
# Guard: the dry run must show every collection landing in TARGET.
mapfile -t dests < <(grep -Eo "bson to restore to [\`'\"]?[^\`'\" ]+" <<<"$ARCHIVE_DRYRUN_OUT" | sed -E "s/^bson to restore to [\`'\"]?//")
(( ${#dests[@]} == ARCHIVE_COLLECTIONS )) || die "could not confirm from the dry run where each collection goes — aborting, nothing was restored"
for dest in "${dests[@]}"; do
  [[ "$dest" == "$TARGET".* ]] || die "the dry run would write to '$dest', not into '$TARGET' — aborting, nothing was restored"
done
log "archive OK: $ARCHIVE_COLLECTIONS collections of '$SRC_DB' → '$TARGET'"

# ── safety copy of the live database before overwriting it ───────────
SAFETY_FILE=""
if (( LIVE && SAFETY )); then
  log "taking a 'prerestore' backup of the current '$APP_DB' first"
  rc=0
  # BACKUP_STOP_BACKEND=0: the backend is stopped and must stay stopped.
  SAFETY_FILE="$(BACKUP_STOP_BACKEND=0 bash "$SCRIPT_DIR/backup-mongo.sh" --label prerestore)" || rc=$?
  if (( rc != 0 && rc != 3 )); then
    die "the safety backup failed — nothing was restored. Fix it, or pass --no-safety-backup to restore without one"
  fi
  SAFETY_FILE="${SAFETY_FILE##*$'\n'}"
fi

# Same lock as backup-mongo.sh: no cron backup of a half-restored database.
if [[ -d "$BACKUP_DIR" && -w "$BACKUP_DIR" ]] && command -v flock >/dev/null 2>&1; then
  exec 9>"$BACKUP_DIR/.backup.lock"
  flock -n 9 || die "a backup or restore is running (lock: $BACKUP_DIR/.backup.lock)"
fi

# ── restore ──────────────────────────────────────────────────────────
args=(--archive --gzip --nsInclude="${SRC_DB}.*" --stopOnError ${rename[@]+"${rename[@]}"})
if (( DROP )); then args+=(--drop); fi
RUN_LOG="$(mktemp "${TMPDIR:-/tmp}/fx-restore.XXXXXX")"
REDACT_TEE="$RUN_LOG"
how=""
if (( DROP )); then how=" (each collection dropped first)"; fi
log "restoring into '$TARGET'$how…"
started=$SECONDS
if ! run_redacted tool_exec mongorestore "${args[@]}" < "$ARCHIVE" >&2; then
  if (( LIVE )); then
    die "mongorestore failed — '$APP_DB' may be partly restored. Re-run, or put back the pre-restore copy: ${SAFETY_FILE:-none taken}"
  fi
  die "mongorestore failed — '$TARGET' may be partly restored; drop it (see the runbook) and retry"
fi
REDACT_TEE=""
failed="$(grep -Eo '[0-9]+ document\(s\) failed to restore' "$RUN_LOG" | tail -n 1 | grep -Eo '^[0-9]+')" || failed=""
restored="$(grep -Eo '[0-9]+ document\(s\) restored successfully' "$RUN_LOG" | tail -n 1 | grep -Eo '^[0-9]+')" || restored="?"
if [[ -n "$failed" && "$failed" != 0 ]]; then die "$failed document(s) failed to restore into '$TARGET' (see above)"; fi
log "OK: $restored documents restored into '$TARGET' in $(( SECONDS - started ))s"

# ── what next ────────────────────────────────────────────────────────
if [[ -n "$MONGO_URI_DB" ]]; then
  edit="in the MONGODB_URI line change  /$APP_DB  to  /$TARGET  (nothing else)"
else
  edit="MONGODB_URI has no /<database>: add  /$TARGET  right after host:port (before any ?)"
fi
echo
if (( LIVE )); then
  cat <<EOF
Restored '$SRC_DB' from ${ARCHIVE##*/} over the live database '$APP_DB'.
Collections that are not in the archive were left as they were.
State before this restore: ${SAFETY_FILE:-NOT SAVED (--no-safety-backup)}
  (to undo, restore that file the same way)

Next:
  1. Check:  docker compose run --rm --no-deps -T backend node - counts $APP_DB < scripts/mongo-inspect.js
  2. Start:  docker compose up -d --no-deps backend
  3. Watch:  curl -s http://127.0.0.1:5080/api/health ; docker compose logs --tail=50 backend
  4. Anything written after the backup was taken is NOT in the database —
     replay and reconcile it (docs/runbooks/wallet-mismatch.md).
EOF
else
  cat <<EOF
Restored '$SRC_DB' from ${ARCHIVE##*/} into '$TARGET'.
The backend still uses '$APP_DB' — nothing it uses was changed.

Compare with the live database (documents per collection):
  docker compose exec -T backend node - counts $APP_DB $TARGET < scripts/mongo-inspect.js

To make the backend use '$TARGET' (switch-over restore):
  1. docker compose stop backend
  2. cp backend/.env "backend/.env.bak.\$(date +%Y%m%d-%H%M%S)"
  3. nano backend/.env — $edit
     check:  grep -c '/$TARGET' backend/.env      (expect 1)
  4. docker compose up -d --no-deps --force-recreate backend
  5. curl -s http://127.0.0.1:5080/api/health ; docker compose logs --tail=50 backend
  Undo: copy the .env.bak back over backend/.env, then step 4 again.
EOF
  if [[ "$TARGET" == *_restore_* ]]; then
    cat <<EOF

When you no longer need it:
  docker compose exec -T backend node - drop-scratch $TARGET < scripts/mongo-inspect.js
EOF
  fi
fi
