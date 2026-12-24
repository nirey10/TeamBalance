# Deploying TeamBalance on a server (Docker)

One container (`Dockerfile`) runs `server.py`, which serves both the web page and the API. The data (`players.csv`,
`settings.csv`) is kept in the Docker volume `teambalance-data`, so it survives restarts, rebuilds and updates.

## Start

On any Linux server with a public IP (open **port 80** in the cloud firewall / security group):

```bash
curl -fsSL https://get.docker.com | sudo sh                 # install Docker (once)
git clone https://github.com/nirey10/TeamBalance.git && cd TeamBalance
sudo docker compose up -d --build
```

Open `http://<server-ip>` and log in: **nbz / nbz8080**.

To use another login, uncomment `TEAMBALANCE_USER` / `TEAMBALANCE_PASSWORD` in `docker-compose.yml`, set your values, and run
`sudo docker compose up -d`. To use port 8000 instead of 80, change `"80:8000"` to `"8000:8000"`.

## Day-to-day

```bash
sudo docker compose logs -f                              # server log
git pull && sudo docker compose up -d --build            # update to the latest code (data is kept)
sudo docker compose down                                 # stop (data is kept; "down -v" would DELETE it)
sudo docker compose cp app:/data/players.csv ./backup-players.csv    # backup
sudo docker compose cp ./backup-players.csv app:/data/players.csv    # restore, then refresh the page
```

Save the server's data into git (copies `/data/*.csv` from the container into `data/`, commits and pushes if anything
changed; `--no-push` to only commit; the VM needs push access to the GitHub repo):
```bash
tools/save_data_to_git.sh
```

Import a pasted WhatsApp list into the permanent players:
```bash
sudo docker compose exec -T app python tools/import_players.py <<'EOF'
<paste the list>
EOF
```

## Notes

- On the very first start the empty volume gets the repo's `data/*.csv`. After that the **server's data is the source of
  truth**: rebuilding never overwrites it, and editing `data/` in the repo has no effect on the server.
- It's plain HTTP: the browser shows "Not secure" and the phone can add it to the home screen, but without offline mode.
- The login is a signed cookie valid for a year; changing the password logs everybody out.
