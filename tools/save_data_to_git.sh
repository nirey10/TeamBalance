#!/bin/sh
# Run on the server: copy the live data (players.csv, settings.csv) out of the Docker container into data/
# of this repo, then commit and push it if anything changed.
#   tools/save_data_to_git.sh            copy + commit + push
#   tools/save_data_to_git.sh --no-push  copy + commit only
set -eu

cd "$(dirname "$0")/.."

PUSH=1
[ "${1:-}" = "--no-push" ] && PUSH=0

# use sudo for docker only when the current user isn't allowed to talk to it
DOCKER="${DOCKER:-docker}"
if ! $DOCKER info >/dev/null 2>&1; then
  DOCKER="sudo $DOCKER"
fi

for f in players.csv settings.csv; do
  # read through "cat" so the file in the repo stays owned by you (not root)
  if ! $DOCKER compose exec -T app cat "/data/$f" > "data/$f.tmp"; then
    rm -f "data/$f.tmp"
    echo "Could not read /data/$f from the container. Is it running? (docker compose ps)" >&2
    exit 1
  fi
  if [ ! -s "data/$f.tmp" ]; then
    rm -f "data/$f.tmp"
    echo "/data/$f is empty in the container; not overwriting data/$f" >&2
    exit 1
  fi
  mv "data/$f.tmp" "data/$f"
done

if git diff --quiet -- data/players.csv data/settings.csv; then
  echo "No changes: the repo already has the server's data."
  exit 0
fi

git --no-pager diff --stat -- data/players.csv data/settings.csv
git add data/players.csv data/settings.csv
git -c user.name="$(git config user.name || echo nirey10)" \
    -c user.email="$(git config user.email || echo nirey10@gmail.com)" \
    commit -q -m "Data from server $(date '+%Y-%m-%d %H:%M')"
echo "Committed: $(git log --oneline -1)"

if [ "$PUSH" = 1 ]; then
  git pull -q --rebase
  git push -q
  echo "Pushed."
fi
