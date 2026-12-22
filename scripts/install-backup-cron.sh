#!/usr/bin/env bash
# Add (or remove) the nightly MongoDB backup in the CURRENT user's crontab.
# Run it on the server as the user that runs deploy.sh (in the docker group).
#
#   bash scripts/install-backup-cron.sh             # daily at 02:30 server time
#   bash scripts/install-backup-cron.sh --at 03:15
#   bash scripts/install-backup-cron.sh --print     # show the line, change nothing
#   bash scripts/install-backup-cron.sh --remove
#
# The job runs `scripts/backup-mongo.sh --label daily` and appends its log to
# <repo>/mongo-backups/backup.log (--log FILE to change). Re-running replaces
# the previous line. Log rotation: docs/runbooks/backup-restore.md.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MARK='# fx-mongo-backup'

usage() { sed -n '2,/^$/{s/^# \{0,1\}//;p;}' "${BASH_SOURCE[0]}"; }
fail() { echo "error: $*" >&2; exit 2; }

AT="02:30"
LOG="$REPO_DIR/mongo-backups/backup.log"
MODE=install
while (( $# )); do
  case "$1" in
    --at) (( $# >= 2 )) || fail "--at needs HH:MM"; AT="$2"; shift 2 ;;
    --log) (( $# >= 2 )) || fail "--log needs a file"; LOG="$2"; shift 2 ;;
    --print) MODE=print; shift ;;
    --remove) MODE=remove; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "unknown argument: $1 (see --help)" ;;
  esac
done

command -v crontab >/dev/null 2>&1 || fail "crontab not found (sudo apt install -y cron)"
[[ "$AT" =~ ^([01]?[0-9]|2[0-3]):([0-5][0-9])$ ]] || fail "--at must be HH:MM (24h), got: $AT"
hour=$(( 10#${BASH_REMATCH[1]} ))
min=$(( 10#${BASH_REMATCH[2]} ))
[[ "$LOG" == /* ]] || LOG="$PWD/$LOG"
# The paths go inside single quotes in a crontab line, where % is special.
for p in "$REPO_DIR" "$LOG"; do
  [[ "$p" != *[\'%]* && "$p" != *$'\n'* ]] || fail "path not usable in a crontab line (contains ' or %): $p"
done

line="$min $hour * * * cd '$REPO_DIR' && PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin bash scripts/backup-mongo.sh --label daily >> '$LOG' 2>&1 $MARK"

if [[ "$MODE" == print ]]; then
  printf '%s\n' "$line"
  exit 0
fi

current="$(crontab -l 2>/dev/null || true)"
others="$(grep -vF "$MARK" <<<"$current" || true)"

if [[ "$MODE" == remove ]]; then
  printf '%s\n' "$others" | crontab -
  echo "Removed the fx-mongo-backup cron line (if there was one) from $(id -un)'s crontab."
  exit 0
fi

# Checks that would otherwise only show up as a silent cron failure at night.
if [[ "$(id -u)" -eq 0 ]]; then
  echo "warning: installing into root's crontab — usually you want the deploy user's (run without sudo)" >&2
fi
if ! docker info >/dev/null 2>&1; then
  echo "warning: '$(id -un)' cannot talk to docker right now (in the docker group? logged out and in since?)" >&2
fi
log_dir="$(dirname "$LOG")"
mkdir -p "$log_dir" 2>/dev/null || fail "cannot create $log_dir"
[[ -w "$log_dir" ]] || fail "$log_dir is not writable by $(id -un) — fix once: sudo chown $(id -un): '$log_dir' && chmod 700 '$log_dir'"
touch "$LOG"

{ if [[ -n "$others" ]]; then printf '%s\n' "$others"; fi; printf '%s\n' "$line"; } | crontab -

tz="$(timedatectl show -p Timezone --value 2>/dev/null || date +%Z)"
cat <<EOF
Installed for $(id -un) — daily at $AT server time ($tz):
  $line

Check:      crontab -l | grep fx-mongo-backup
Try it now: cd '$REPO_DIR' && bash scripts/backup-mongo.sh --label daily
Log:        tail -n 30 '$LOG'
Rotation:   see "Log rotation" in docs/runbooks/backup-restore.md
EOF
