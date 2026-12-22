# Runbook: Database backup and restore

**Owner:** whoever deploys. **Applies to:** the production server (docker
compose) — with the compose `mongo` container or MongoDB Atlas.

| Script | What it does |
|---|---|
| `scripts/backup-mongo.sh` | one verified, timestamped archive of the app database |
| `scripts/restore-mongo.sh` | restores an archive into a scratch database (default) or over the live one |
| `scripts/install-backup-cron.sh` | the nightly 02:30 job |
| `scripts/mongo-inspect.js` | per-collection document counts / drop a scratch database |
| `deploy.sh` | takes a `predeploy` backup before it changes anything |

Run them with `bash scripts/…` from the repo root on the server, as the
deploy user (the one in the `docker` group, not root).

## What is backed up — and what is not

**Backed up:** the database the backend uses — every collection and index of
the database named in `MONGODB_URI` (`backend/.env`), e.g. `trading_platform`:
users, wallets, ledger, orders, trades, KYC status, settings, brokers…

**Not backed up — keep these safe separately:**

| What | Why it matters | Do this |
|---|---|---|
| `backend/.env` | all secrets; `BROKER_ENCRYPTION_KEY(S)` decrypts the broker tokens stored *in* the backup — without it they are unreadable | copy into the password manager after every change |
| repo-root `.env` | `MONGO_INITDB_ROOT_USERNAME/PASSWORD` of the compose Mongo | password manager |
| `backend/uploads/` | KYC documents (files on disk, not in Mongo) | e.g. `tar -czf mongo-backups/uploads_$(date -u +%Y%m%d).tar.gz -C backend uploads` and copy off-site with the archives |
| host nginx + certificates | recreatable | DEPLOY.md steps 5–6 |

Backups hold everything about every client — emails, phone numbers, password
hashes, 2FA secrets, balances. Treat each archive like the database itself:
the folder is `chmod 700`, archives `600`; an off-site bucket must be private
and encrypted.

## Where, how long, how

- **Where:** `mongo-backups/` in the repo checkout (`BACKUP_DIR`), gitignored —
  `git reset --hard` in `deploy.sh` leaves it alone. **Never run `git clean -fdx`
  there** (it deletes the backups and `backend/.env`), and never
  `docker compose down -v` (deletes the database volume).
- **Name:** `<db>_<UTC yyyymmddThhmmssZ>_<label>.archive.gz` plus a `.sha256`
  next to it. Labels: `daily` (cron), `predeploy` (deploy.sh), `prerestore`
  (restore-mongo.sh before overwriting), `manual`.
- **Retention:** the newest 14 of *each* label (`BACKUP_KEEP`); older ones are
  deleted only after a new backup has passed verification.
- **How:** `mongodump --db <db> --archive --gzip`, run inside the compose
  `mongo` container (`docker compose exec -T`) when the URI's host is `mongo`;
  for Atlas or another remote server, with the host's MongoDB Database Tools
  100.x if installed, else from the same container. The URI is never put on a
  command line or in the log.
- **Settings:** environment variables, or `backup.env` at the repo root — copy
  `scripts/backup.env.example`, every option is explained there.

**Off-site copy — set it up.** `mongo-backups/` is on the same disk as the
database: a lost disk or server takes the backups with it. Set
`BACKUP_OFFSITE_CMD` in `backup.env` (examples for S3, rclone and scp in the
example file). It runs after every verified backup; if it fails the script
exits 3, the local backup is kept, and `deploy.sh` carries on.

**Consistency.** mongodump copies collections one after another while the app
keeps writing. Each collection is consistent in itself, but a trade written
during the dump can be in `trades` and not yet in `walletledgers`. After any
restore, run the wallet reconciliation ([wallet-mismatch.md](wallet-mismatch.md)).
For an exact point-in-time copy (e.g. before a risky migration), run
`BACKUP_STOP_BACKEND=1 bash scripts/backup-mongo.sh` — the backend is stopped
for the dump (usually well under a minute) and started again.

**Atlas.** If `MONGODB_URI` is an Atlas cluster, these scripts dump it over the
network the same way. On a dedicated cluster (M10+) also turn on Atlas Cloud
Backup with point-in-time restore; these archives are then a second,
provider-independent copy.

## Set up (once, on the server)

```bash
cd ~/trading-platform\ \ last\ and/          # the repo checkout
bash scripts/backup-mongo.sh                 # first backup by hand — read the log
bash scripts/install-backup-cron.sh          # daily 02:30 server time (--at HH:MM to change)
crontab -l | grep fx-mongo-backup            # the line is there
timedatectl | grep 'Time zone'               # "server time" — EC2 Ubuntu is UTC
cp scripts/backup.env.example backup.env && nano backup.env   # BACKUP_OFFSITE_CMD at least
```

The cron line it installs (repo path filled in):

```
30 2 * * * cd '/home/ubuntu/<repo>' && PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin bash scripts/backup-mongo.sh --label daily >> '/home/ubuntu/<repo>/mongo-backups/backup.log' 2>&1 # fx-mongo-backup
```

More often (smaller data loss, see RPO below): edit the line to e.g.
`30 */6 * * *` — four a day; raise `BACKUP_KEEP` to 56 to keep two weeks.

**First deploy that brings these scripts:** the `deploy.sh` already on the
server is the old one and takes no backup. That once: `git pull && bash
scripts/backup-mongo.sh`, then `./deploy.sh`.

### Log rotation

The job appends to `mongo-backups/backup.log` (a few lines a day). Rotate it
monthly, keep a year (once, as root; fill in the path and user):

```bash
sudo tee /etc/logrotate.d/fx-mongo-backup >/dev/null <<'EOF'
"/home/ubuntu/<repo>/mongo-backups/backup.log" {
    monthly
    rotate 12
    compress
    missingok
    notifempty
    copytruncate
    su ubuntu ubuntu
}
EOF
sudo logrotate --debug /etc/logrotate.d/fx-mongo-backup   # dry run: no errors
```

## Is it working? (check weekly — takes a minute)

```bash
tail -n 20 mongo-backups/backup.log          # last run ends "OK: <name> — N collections, … KB"
bash scripts/restore-mongo.sh --list         # a daily archive from last night
grep -c 'ERROR' mongo-backups/backup.log     # compare with last week's number
```

Every backup has already been verified when it was made: the file is
non-empty, `gzip -t` passes (complete, not truncated) and `mongorestore
--dryRun` reads it and finds the database's collections — otherwise the run
fails and the previous backups stay. To re-check a copy (e.g. one downloaded
from off-site): `cd <dir> && sha256sum -c <name>.archive.gz.sha256`.

A night without a new `daily` archive means cron did not run or failed:
check `crontab -l`, then run the line by hand and read its output.

## Restore into a scratch database (safe — nothing live changes)

Use this first in every incident: look before you overwrite anything.

```bash
bash scripts/restore-mongo.sh --list
bash scripts/restore-mongo.sh --yes --db trading_platform mongo-backups/trading_platform_<time>_daily.archive.gz
```

`--db` is the database inside the archive (the first part of its name). It
restores into a **new** database `trading_platform_restore_<yyyymmdd_hhmmss>`,
checking first (checksum, gzip, dry run, and that every collection goes into
the new name). Then:

```bash
# documents per collection, live vs restored
docker compose exec -T backend node - counts trading_platform trading_platform_restore_<time> < scripts/mongo-inspect.js
# when done
docker compose exec -T backend node - drop-scratch trading_platform_restore_<time> < scripts/mongo-inspect.js
```

## Real restore

Decide what you are recovering from, and how far back. Everything written
after the archive was taken is lost from the database and must be replayed
from audit logs, the payment gateway (Razorpay dashboard) and LP/broker
statements — see [wallet-mismatch.md](wallet-mismatch.md).

**Option A — switch over (preferred: fastest, keeps the broken data for
investigation).** Restore into a scratch database as above, check it, then
point the backend at it. `restore-mongo.sh` prints these exact steps with
the names filled in:

1. `docker compose stop backend` — no more writes to the old database.
2. `cp backend/.env "backend/.env.bak.$(date +%Y%m%d-%H%M%S)"`
3. `nano backend/.env` — in `MONGODB_URI` change `/trading_platform` to
   `/trading_platform_restore_<time>`, nothing else.
   Check: `grep -c '/trading_platform_restore_<time>' backend/.env` → `1`.
4. `docker compose up -d --no-deps --force-recreate backend` (a plain
   `restart` would keep the old URI).
5. `curl -s http://127.0.0.1:5080/api/health` and
   `docker compose logs --tail=50 backend`.

Undo: copy the `.env.bak` back and repeat step 4. The backups now dump the
new database name, so archive names change with it.

**Option B — overwrite the live database in place.**

```bash
docker compose stop backend
bash scripts/restore-mongo.sh --yes --db trading_platform --drop --into trading_platform mongo-backups/<archive>
docker compose up -d --no-deps backend
```

It refuses while the backend runs, and first saves the current state as a
`prerestore` archive (restore that the same way to undo; `--no-safety-backup`
skips it, e.g. when the database is too broken to dump). Each collection in
the archive is dropped and replaced; collections that are *not* in the
archive are left as they are.

Either way, afterwards: run the reconciliation, check a few known users and
balances in the admin console, and write down what was lost.

**Archive from off-site:** download it and its `.sha256` into
`mongo-backups/`, then restore as above (the checksum is checked). **New
server:** follow DEPLOY.md up to `docker compose up -d`, copy the archive
over, restore with Option B (the empty database stands in for "live").

## Monthly restore test (15 minutes — a backup is only real once restored)

1. `bash scripts/restore-mongo.sh --list` — take last night's `daily`.
2. `time bash scripts/restore-mongo.sh --yes --db trading_platform mongo-backups/<that archive>`
3. Compare: `docker compose exec -T backend node - counts trading_platform trading_platform_restore_<time> < scripts/mongo-inspect.js`
   — no collection MISSING; counts close to live (live has grown since 02:30).
4. Drop it: `docker compose exec -T backend node - drop-scratch trading_platform_restore_<time> < scripts/mongo-inspect.js`
5. Once a quarter do the same with a copy fetched **from off-site** instead.
6. Add a line below. If anything failed, fix it the same day.

| Date | Archive | Restore took | Result / by |
|---|---|---|---|
| | | | |

## RPO / RTO in plain words

- **How much data can we lose (RPO):** up to one day — everything since the
  last nightly backup (02:30), or since the last deploy if that was later.
  It has to be re-entered or replayed by hand. To lose less, back up more
  often (cron above) or run Mongo on Atlas with point-in-time backup.
- **If the whole server or disk is lost:** only the off-site copies exist. If
  `BACKUP_OFFSITE_CMD` is not set, **everything** is lost — set it.
- **How long until we are back (RTO):** the time to restore, plus checking.
  For a database of a few hundred MB the restore itself takes minutes — the
  monthly test measures it (column "Restore took"). Plan on about an hour
  from "we restore" to "trading again" with an archive on the server; add the
  download time for an off-site copy, and a few hours for a new server.

## Troubleshooting

| Message | Fix |
|---|---|
| `mongo-backups is not writable by ubuntu` | Docker created the folder as root (it is a bind mount). Once: `sudo chown ubuntu: mongo-backups && chmod 700 mongo-backups` |
| `compose service 'mongo' is not running` | `docker compose up -d mongo`; check `docker compose ps` |
| `not enough disk` | `df -h`; `docker system df`; lower `BACKUP_KEEP` or delete old `manual` archives; never fill the disk — Mongo lives on it |
| `MONGODB_URI names no database` | add `/<db>` to the URI, or set `MONGO_DB=` in `backup.env` |
| `points at 127.0.0.1 … Database Tools are not installed` | the URI is a host-local Mongo: install `mongodb-database-tools` (MongoDB's apt repo), or fix the URI |
| `another backup or restore is running` | wait; check with `pgrep -af mongo` — the lock is released when that process ends; then re-run |
| `mongodump failed` / `Authentication failed` | the same URI must work for the backend: `docker compose logs --tail=50 backend` |
| exit 3, `off-site copy FAILED` | local backup is fine; run the `BACKUP_OFFSITE_CMD` by hand to see why (credentials, bucket, network) |
| deploy says `Backup failed — deploy aborted` | fix the cause above; only if you must ship anyway: `SKIP_BACKUP=1 ./deploy.sh` |
