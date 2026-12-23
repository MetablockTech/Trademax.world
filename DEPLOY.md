# Manual EC2 Deployment — your-domain.com

## Live server — trademax.world

| | |
|---|---|
| Server | VPS 191.215.59.11 (Ubuntu 24.04), shared with another project |
| Repo checkout | `/home/trademax` (compose project `trademax`) |
| Containers | `fx-mongo`, `fx-backend` → 127.0.0.1:5080, `fx-admin` → 127.0.0.1:8092 |
| Host nginx | `/etc/nginx/sites-available/trademax.world` (copy of `nginx/trademax.world.conf`) |
| DNS | A `@` and A `www` → 191.215.59.11; www redirects to the apex |
| Env | `/home/trademax/backend/.env` and `/home/trademax/.env` (Mongo root user); exist only on the server, so back them up |

Ports already taken on this box by the other project (`/home/uptrade24`,
containers `tp-*`, sites uptrade24.com / fundedme.com): 5000, 5100, 8081,
8082, 8083, 8084. Don't bind anything new to them, and never run
`docker compose down -v` or `docker system prune -af` in either folder
without checking what the other project needs.

The checkout on the server is not a git clone, so `deploy.sh`'s `git pull`
does not work there yet: add a GitHub deploy key and clone, or upload a
tarball of the repo and run `docker compose up -d --build`.

## Architecture

```
Internet  →  EC2 :80/:443  →  Host nginx (TLS)  →  Docker containers
                                                    ├─ fx-backend  127.0.0.1:5080
                                                    └─ fx-admin    127.0.0.1:8092

Single domain (Cloudflare/registrar A record → the server's public IP,
`curl -s https://checkip.amazonaws.com` on the box):
  your-domain.com
    /api/*    → backend  (Node API — the mobile app and the admin console)
    /ws       → backend  (WebSocket)
    /admin/*  → admin SPA
    /*        → backend  (its own pages: landing with the app download
                          link, /verify-email, /reset-password)

Trading happens in the mobile app. The web trading client (fx-client) was
removed on 2026-11-26 — see "Removing the web client from a running server".

  api.your-domain.com — the previous domain. Since 2026-09-28 it
  resolves to a different server, so nothing reaches this box through it.

Live host nginx file: /etc/nginx/conf.d/apitradepro.conf (conf.d on the
current server, not sites-available). Server IP: YOUR_SERVER_IP.
```

---

## 1. EC2 prep (one-time)

SSH into your Ubuntu EC2:

```bash
ssh -i ~/your-key.pem ubuntu@<server-ip>

# Update
sudo apt update && sudo apt upgrade -y

# Docker + Compose plugin
sudo apt install -y docker.io docker-compose-v2 git nginx certbot python3-certbot-nginx
sudo systemctl enable --now docker
sudo usermod -aG docker $USER

# Log out + back in so the new group takes effect, then verify:
docker ps
```

Security group on EC2 → inbound: **22 (SSH)**, **80 (HTTP)**, **443 (HTTPS)**. Nothing else needs to be open — the three containers are bound to 127.0.0.1 only.

---

## 2. Clone repo

```bash
cd ~
git clone https://github.com/<you>/trading-platform.git
cd "trading-platform  last and"   # or whatever your folder name is
```

---

## 3. Backend env file

```bash
cp backend/.env.example backend/.env
nano backend/.env
```

Set at minimum:
```
NODE_ENV=production
PORT=5000

# Atlas connection string
MONGODB_URI=mongodb+srv://USER:PASS@cluster.mongodb.net/trading_platform?retryWrites=true&w=majority
# …or the compose `mongo` container (root user from the repo-root .env:
# MONGO_INITDB_ROOT_USERNAME / MONGO_INITDB_ROOT_PASSWORD):
# MONGODB_URI=mongodb://ROOT_USER:ROOT_PASS@mongo:27017/trading_platform?authSource=admin
# Backups read this same line — docs/runbooks/backup-restore.md

# Generate fresh: openssl rand -hex 64
JWT_ACCESS_SECRET=...
JWT_REFRESH_SECRET=...

# CORS — same-origin under path-based routing, so just the host(s) serving
# the site. Comma-separated.
CORS_ORIGINS=https://your-domain.com

# Links in emails (password reset, verification). The backend serves those
# pages itself. (An older .env calling it CLIENT_URL still works.)
PUBLIC_URL=https://your-domain.com

# HTTPS posture (host nginx terminates TLS, but containers see http internally — set true ONLY after certbot is done)
HTTPS_ENABLED=true
ADMIN_REQUIRE_2FA=true
KYC_REQUIRED=true

# Razorpay / Sentry / Finnhub / etc.
RAZORPAY_KEY_ID=...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
FINNHUB_API_KEY=...
SENTRY_DSN=
```

Save + exit.

---

## 4. Build + start containers

```bash
cd ~/trading-platform\ \ last\ and/   # adjust path
docker compose up -d --build
docker compose ps     # all three should say "Up"
docker compose logs -f backend
```

Backend logs should show `MongoDB connected` + `Server listening { port: 5000 }`. Ctrl-C to stop tailing.

---

## 5. Wire host nginx

```bash
# Copy the single vhost into nginx's sites-available
sudo cp nginx/your-domain.com.conf \
        /etc/nginx/sites-available/your-domain.com

# Enable
sudo ln -sf /etc/nginx/sites-available/your-domain.com \
            /etc/nginx/sites-enabled/

# Drop the default catch-all (causes hostname-matching conflicts)
sudo rm -f /etc/nginx/sites-enabled/default

# Test + reload
sudo nginx -t
sudo systemctl reload nginx
```

Smoke test — HTTP (before SSL):
```bash
curl -H 'Host: your-domain.com' http://localhost/api/health
# {"status":"ok",...}

curl -I -H 'Host: your-domain.com' http://localhost/
# HTTP/1.1 200 OK (the backend's landing page)
```

If DNS is propagated, also test from your laptop:
```bash
curl http://your-domain.com/api/health
curl http://your-domain.com/
curl http://your-domain.com/admin/
```

---

## 6. SSL via Certbot

```bash
sudo certbot --nginx \
  -d your-domain.com \
  --redirect --agree-tos -m you@yourmail.com --no-eff-email
```

Certbot will:
1. Verify via HTTP-01 (uses port 80 — must be reachable from internet)
2. Get cert from Let's Encrypt
3. **Modify the nginx config in place** to add `listen 443 ssl` + redirect HTTP → HTTPS
4. Reload nginx

Auto-renewal is set up via systemd timer — verify:
```bash
sudo systemctl list-timers certbot
sudo certbot renew --dry-run
```

After certbot success, edit `backend/.env`:
```
HTTPS_ENABLED=true
```
Then RECREATE the backend container so it serves HSTS + CSP correctly:
```bash
docker compose up -d --no-deps --force-recreate backend
```
Not `docker compose restart backend`: the backend reads `backend/.env` through
`env_file`, and a restart keeps the environment the container was created
with — an edited `.env` silently does nothing until the container is recreated.

---

## 7. Seed instruments + create the first Super Admin (one-time)

```bash
# Production-safe seed (instruments + plans + global routing setting)
docker compose exec backend node src/utils/seedProd.js
```

There is no web sign-up any more (the web client was removed on 2026-11-26;
the domain root is the app-download page) and no script creates an admin.
Create an ordinary account, then promote it:

1. **Create the account** — sign up in the mobile app built for this domain
   (`mobile/app.json` → `extra.apiBaseUrl`), **not** a broker's white-label
   app: an account belongs to the site it signed up on, and the Super Admin
   must be on the platform's own (the DEFAULT broker). No app build at hand?
   Call the API the app uses:
   ```bash
   curl -sS https://your-domain.com/api/auth/register \
     -H 'Content-Type: application/json' \
     -d '{"email":"you@yourmail.com","password":"<a strong password>","firstName":"Your","lastName":"Name"}'
   ```
2. **Open mongosh on the app database** (the name in `MONGODB_URI`, e.g. `trading_platform`):
   ```bash
   # Compose Mongo — prompts for MONGO_INITDB_ROOT_PASSWORD (repo-root .env):
   docker compose exec mongo sh -c 'exec mongosh -u "$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase admin trading_platform'
   # Atlas — on your laptop: mongosh "<MONGODB_URI from backend/.env>", or Atlas → Data Explorer → mongosh
   ```
3. **Promote it** (fields from `backend/src/models/User.js`, role from `ROLES` in
   `backend/src/config/constants.js`; email is unique per broker, hence the `tenantId`):
   ```js
   const platform = db.tenants.findOne({ isDefault: true })._id
   db.users.updateOne(
     { email: 'you@yourmail.com', tenantId: platform },
     { $set: { role: 'SUPER_ADMIN', isActive: true, loginEnabled: true,
               kycStatus: 'APPROVED', isEmailVerified: true } }
   )
   // expect matchedCount: 1. If 0: db.users.find({ email: 'you@yourmail.com' }, { tenantId: 1, role: 1 })
   ```

Visit https://your-domain.com/admin → login → Profile → **Enable 2FA immediately** (production has `ADMIN_REQUIRE_2FA=true`; otherwise next login is locked).

---

## 8. Re-deploy after code changes

Push to GitHub on your laptop. On EC2:

```bash
cd ~/trading-platform\ \ last\ and/
./deploy.sh
```

That script: MongoDB backup (label `predeploy`; the deploy stops, unchanged, if it fails — `SKIP_BACKUP=1 ./deploy.sh` to override) → `git pull` → `docker compose up -d --build` → prune dangling images. ~1 min for code-only change, ~3-5 min if `package.json` changed, plus the backup.

For just backend code change (faster — no backup, so take one first):
```bash
bash scripts/backup-mongo.sh
git pull
docker compose up -d --build backend
```

---

## Database backups (one-time setup, then automatic)

Full runbook — what is covered, verify, restore, monthly test, RPO/RTO:
**[docs/runbooks/backup-restore.md](docs/runbooks/backup-restore.md)**.

```bash
cd ~/trading-platform\ \ last\ and/
bash scripts/backup-mongo.sh                       # first backup by hand → mongo-backups/
bash scripts/install-backup-cron.sh                # nightly at 02:30 server time
cp scripts/backup.env.example backup.env && nano backup.env   # set BACKUP_OFFSITE_CMD
```

- Archives: `mongo-backups/<db>_<UTC time>_<label>.archive.gz`, newest 14 per
  label kept; works with the compose Mongo and with Atlas (reads `MONGODB_URI`
  from `backend/.env`).
- `deploy.sh` takes a `predeploy` backup first. The first deploy that brings
  the scripts still runs the old `deploy.sh`: that once, `git pull && bash
  scripts/backup-mongo.sh` before `./deploy.sh`.
- Restore (always into a scratch database first): `bash scripts/restore-mongo.sh --list`,
  then `bash scripts/restore-mongo.sh --yes --db <db> <archive>`.
- `backend/.env`, the repo-root `.env` and `backend/uploads/` (KYC files) are
  not in these backups — see the runbook.

---

## 9. Debug commands

```bash
# Status of all three containers
docker compose ps

# Live logs — single service
docker compose logs -f backend
docker compose logs -f admin

# Last 200 lines, all services
docker compose logs --tail=200

# Shell into a container
docker compose exec backend sh
docker compose exec admin sh

# Restart one service (keeps its old environment — after editing
# backend/.env use: docker compose up -d --no-deps --force-recreate backend)
docker compose restart backend

# Stop everything
docker compose down

# Stop + remove volumes too — DELETES THE DATABASE (the mongo-data volume).
# Never on production without a fresh backup (bash scripts/backup-mongo.sh).
docker compose down -v

# Verify host nginx config syntax
sudo nginx -t

# Live nginx access log
sudo tail -f /var/log/nginx/access.log

# Errors only
sudo tail -f /var/log/nginx/error.log

# Disk usage by Docker
docker system df

# Reclaim disk — removes stopped containers + dangling images + unused networks
docker system prune -f

# Aggressive cleanup — also removes UNUSED images (careful)
docker system prune -af

# Backend healthcheck from inside the box
curl http://127.0.0.1:5080/api/health   # host-side port; the container listens on 5000
curl http://127.0.0.1:5080/api/ready

# WebSocket smoke (needs wscat: npm i -g wscat)
wscat -c wss://your-domain.com/ws
```

---

## Common issues

| Symptom | Likely cause | Fix |
|---|---|---|
| `connect ECONNREFUSED 127.0.0.1:27017` in backend logs | `MONGODB_URI` still points at localhost | Edit `backend/.env` to Atlas URI; `docker compose up -d --no-deps --force-recreate backend` |
| Browser 404 on `/trade` refresh | SPA fallback missing | Verify container nginx config has `try_files $uri /index.html;` — should already be in place |
| CORS error in browser console | `CORS_ORIGINS` missing your domain | Add exact `https://your-domain.com` to `backend/.env`, then `docker compose up -d --no-deps --force-recreate backend` |
| Admin assets 404 under /admin/ | `VITE_BASE` not `/admin/` at build time | Rebuild admin image with `--build-arg VITE_BASE=/admin/` |
| Certbot fails: "No A record" | DNS not propagated yet | Wait 5-15 min, verify with `dig your-domain.com +short` returning the server's public IP |
| WebSocket fails after SSL | `wss://` URL wrong / nginx /ws block missing | Verify nginx config has the WS `Upgrade` headers in the /ws location |
| Razorpay webhook fails signature | Wrong `RAZORPAY_WEBHOOK_SECRET` | Copy from Razorpay dashboard → Webhooks → reveal secret |
| Admin login 403 with ADMIN_2FA_REQUIRED | Admin hasn't enabled 2FA | Temporarily set `ADMIN_REQUIRE_2FA=false` → login → enable 2FA → set back to true → `docker compose up -d --no-deps --force-recreate backend` |

---

## File map for this deploy

```
trading-platform/
├── deploy.sh                            ← one-line redeploy (backs up MongoDB first)
├── docker-compose.yml                   ← 3 services, all bound to 127.0.0.1
├── backup.env                           ← (gitignored, optional) backup settings
├── mongo-backups/                       ← (gitignored) archives + backup.log
├── scripts/                             ← backup-mongo.sh, restore-mongo.sh, install-backup-cron.sh
│                                          (docs/runbooks/backup-restore.md)
├── backend/
│   ├── Dockerfile                       ← API only, port 5000
│   ├── .env                             ← (gitignored) prod secrets
│   └── src/server.js                    ← reads CORS_ORIGINS, HTTPS_ENABLED
├── admin/
│   ├── Dockerfile                       ← vite build (VITE_BASE=/admin/) → nginx alpine
│   ├── nginx.conf                       ← in-container, SPA try_files
│   └── .env.example
└── nginx/                               ← host nginx config (single vhost)
    └── your-domain.com.conf
```

---

## Moving to a new domain

The admin console is origin-relative (`/api`, and the WebSocket URL is
derived from the page), so it needs NO rebuild — it works on whatever domain
serves it. A move is configuration only (plus a mobile build, step 6):

1. **DNS** — an A record for the new name → the server's IP (`hostname -I` on
   the box; currently YOUR_SERVER_IP). Set its TTL to 300 FIRST: the DNS panel
   (Hostinger, ns1/ns2.dns-parking.com) defaults to 14400 s, so a wrong IP
   entered even once stays cached by ISPs for up to 4 hours — which is exactly
   what happened on 2026-09-28. No AAAA record unless nginx serves IPv6 —
   Let's Encrypt tries IPv6 first. Verify with `nslookup <new> 8.8.8.8` before
   step 3: a wrong or still-cached IP makes certbot fail with a 404 from
   whatever server that IP belongs to.
2. **nginx** — add the new name to `server_name` in the live file
   (`/etc/nginx/conf.d/apitradepro.conf` today; find it with
   `grep -l 'location /admin/' /etc/nginx/conf.d/* /etc/nginx/sites-enabled/*`).
   `deploy.sh` never touches `/etc/nginx`, so the edit survives deploys.
3. **Certificate** — `sudo certbot --nginx -d <new> --redirect`. Add `-d <old>`
   only if the old name still points at this server — certbot fails the whole
   request if any one name does not.
4. **`backend/.env`** — back it up first (it has no other copy). Add
   `https://<new>` to `CORS_ORIGINS`; set `PUBLIC_URL` (or the older
   `CLIENT_URL`, and `BROKER_OAUTH_REDIRECT_URI` if set) to the new domain.
   Then `docker compose up -d --no-deps --force-recreate backend`.
5. **Outside the server** — broker-connect OAuth apps (redirect
   `https://<new>/api/broker/oauth/<broker>/callback`) and the Razorpay webhook
   (`https://<new>/api/webhooks/razorpay`), if configured.
6. **Mobile** — the app's domain is baked into its build: `mobile/app.json`
   `extra.apiBaseUrl` (or the broker's `mobile/brands/<slug>/brand.json`), then a
   new build (`mobile/docs/WHITE-LABEL.md`).

When nothing uses the old domain any more, drop it from `server_name` and
`CORS_ORIGINS`, and recreate the backend.

---

## Removing the web client from a running server

The web trading client (container `fx-client`) was removed on 2026-11-26;
clients trade in the mobile app. The host nginx files live outside the repo,
so a server that ran the client needs these steps once, **in this order** —
deploying first would leave `/` pointing at a container that no longer exists
(502):

1. **Host nginx — the platform's file** (`grep -l 'location /admin/'
   /etc/nginx/conf.d/* /etc/nginx/sites-enabled/*`): in `location / { … }`,
   change `proxy_pass` from the client's port (`127.0.0.1:8081` or `:8091`) to
   the backend's, `http://127.0.0.1:5080`. Keep the `Host` /
   `X-Forwarded-*` headers — the backend picks the broker by Host.
2. **Host nginx — each broker domain** written by `add-broker-domain.sh`:
   ```bash
   sudo sed -i 's#proxy_pass http://127.0.0.1:8091;#proxy_pass http://127.0.0.1:5080;#' /etc/nginx/conf.d/broker-*.conf
   sudo nginx -t && sudo systemctl reload nginx
   ```
3. **`backend/.env`** — back it up, then rename `CLIENT_URL` to `PUBLIC_URL`
   (optional: the old name is still read) and drop `FRONTEND_URL` (the
   "login with broker" flow it served is gone).
4. **`./deploy.sh`** — `--remove-orphans` stops and removes `fx-client`.
5. **Check:**
   ```bash
   curl -sI https://your-domain.com/ | head -1                          # 200 — landing page
   curl -s  https://your-domain.com/verify-email?token=x | grep -c 'not valid'   # 1
   docker ps --format '{{.Names}}' | grep -c fx-client                  # 0
   ```

Emails already sent keep working: `/verify-email` and `/reset-password` are
the same URLs the web client used, now answered by the backend.
