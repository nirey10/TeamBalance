# Deploying TeamBalance on a server (Docker)

Two containers, started by `docker-compose.yml`:

- **app** – `server.py` (Python stdlib, serves the page *and* the API) built from the `Dockerfile`. The CSV data lives in the
  Docker volume `teambalance-data` mounted at `/data`, so it survives restarts, rebuilds and updates.
- **caddy** – the only thing exposed to the internet (ports 80/443). It gets a free HTTPS certificate automatically (Let's Encrypt),
  asks for a **username + password** (the app itself has no login, and anyone who can open it can edit), compresses responses and
  forwards everything to `app:8000`. The manifest and icons stay public so phones can install the app.

## 1. Server

Any Linux VM with a public IP (e.g. Ubuntu 22.04/24.04, 1 vCPU / 512 MB is plenty).

1. **Open ports 80 and 443** (TCP; 443 UDP optional) in the cloud firewall / security group. Port 80 is needed for the certificate.
2. Install Docker:
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER      # then log out and back in
   ```
3. Get the code:
   ```bash
   git clone https://github.com/nirey10/TeamBalance.git && cd TeamBalance
   ```

## 2. Address: public IP, domain, or plain HTTP

Set `DOMAIN` in `.env` to one of:

| You have | `DOMAIN=` | Open | HTTPS / phone install |
| --- | --- | --- | --- |
| only a public IP (recommended) | `203-0-113-7.sslip.io` (your IP with dashes) | `https://203-0-113-7.sslip.io` | yes |
| your own domain (DNS **A** record → server IP) | `teams.example.com` | `https://teams.example.com` | yes |
| a quick first test | `:80` | `http://203.0.113.7` | no (HTTP only) |

`sslip.io` is a free public DNS service: any name `a-b-c-d.sslip.io` resolves to the IP `a.b.c.d`, so Caddy can get a real
certificate without you buying a domain. A bare IP with `:80` works too, but the browser shows "Not secure", the password is
sent unencrypted and the app can't be installed offline, so use it only to check that everything runs.

## 3. Configure and start

```bash
cp .env.example .env
docker run --rm caddy:2-alpine caddy hash-password --plaintext 'choose-a-password'   # copy the $2a$14$... output
nano .env        # set DOMAIN, AUTH_USER, and AUTH_HASH='<the hash>'  (keep the single quotes)
docker compose up -d --build
docker compose ps            # app should be "healthy", caddy "running"
docker compose logs -f caddy # watch the certificate being obtained (Ctrl+C to stop watching)
```

Open the address, log in with that user/password, done. On the phone: open it, then *Add to Home Screen* (Safari) or
*Install app* (Chrome).

On the very first start the volume is empty, so the app copies the `data/players.csv` and `data/settings.csv` that were in the repo
when the image was built. After that the **server's volume is the source of truth**: rebuilding never overwrites it, and editing
`data/` in the repo has no effect on the server.

## 4. Day-to-day

```bash
docker compose logs -f app                      # server log
git pull && docker compose up -d --build        # update to the latest code (data is kept)
docker compose restart app                      # restart
docker compose down                             # stop (data is kept; "down -v" would DELETE it)
```

**Backup / restore** the data:
```bash
docker compose cp app:/data/players.csv  ./backup-players.csv
docker compose cp app:/data/settings.csv ./backup-settings.csv
docker compose cp ./backup-players.csv app:/data/players.csv     # restore, then refresh the page
```

**Import a pasted WhatsApp list** into the permanent players (same rules as locally):
```bash
docker compose exec -T app python tools/import_players.py <<'EOF'
<paste the list>
EOF
```

**Change the password**: generate a new hash (step 3), edit `AUTH_HASH` in `.env`, `docker compose up -d`.

## 5. Without Caddy (e.g. behind your own proxy, or a private network)

```bash
docker build -t teambalance .
docker run -d --name teambalance --restart unless-stopped -p 8000:8000 -v teambalance-data:/data teambalance
```
Then open `http://<server-ip>:8000`. There is **no password** in this mode — don't expose it to the internet like that.

## Notes

- Container settings (env vars): `PORT` (8000), `HOST` (0.0.0.0), `TEAMBALANCE_DATA_DIR` (`/data`), `SEED_DATA=0` to start with
  an empty list instead of the repo's CSVs, `TZ`.
- The app runs as a non-root user (uid 10001). With the named volume this just works; if you switch to a bind mount
  (`./data:/data`), first `sudo chown -R 10001:10001 ./data`.
- Health check: `GET /api/health` → `{"ok": true}` (used by Docker; Caddy waits for it before starting).
- `docker stop` sends SIGTERM; the server stops immediately (CSV writes are atomic, so nothing is half-written).
