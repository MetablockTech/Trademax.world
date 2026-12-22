#!/usr/bin/env bash
# Manual deploy helper. Run on the EC2 box from the repo root:
#
#   ./deploy.sh
#
# First backs up MongoDB (scripts/backup-mongo.sh, label "predeploy") and
# stops — before changing anything — if that backup fails. To deploy
# without a backup (only when you know why it fails): SKIP_BACKUP=1 ./deploy.sh
# Then pulls latest from git, rebuilds the containers (mongo, backend, admin),
# restarts. --remove-orphans drops a container whose service left the
# compose file — the old fx-client (web trading client, removed 2026-11-26).
# No CI/CD — you SSH in and run this whenever you want to ship.
# Backups: docs/runbooks/backup-restore.md

set -euo pipefail
cd "$(dirname "$0")"

if [[ "${SKIP_BACKUP:-0}" == "1" ]]; then
  echo "▸ SKIP_BACKUP=1 — deploying WITHOUT a fresh database backup"
else
  echo "▸ Backing up MongoDB before changing anything…"
  rc=0
  bash scripts/backup-mongo.sh --label predeploy || rc=$?
  if [[ $rc -eq 3 ]]; then
    echo "  ! The local backup is fine, but its off-site copy failed (see above) — continuing."
  elif [[ $rc -ne 0 ]]; then
    echo "✗ Backup failed (exit $rc) — deploy aborted, nothing was changed." >&2
    echo "  Fix the cause (docs/runbooks/backup-restore.md → Troubleshooting)," >&2
    echo "  or deploy without a backup:  SKIP_BACKUP=1 ./deploy.sh" >&2
    exit 1
  fi
fi

echo "▸ Pulling latest…"
git fetch --all
git reset --hard origin/main

echo "▸ Rebuilding + restarting containers…"
docker compose up -d --build --remove-orphans

echo "▸ Pruning dangling images (frees disk)…"
docker image prune -f

echo "▸ Status:"
docker compose ps

echo
echo "✓ Deployed. Tail logs with:  docker compose logs -f"
