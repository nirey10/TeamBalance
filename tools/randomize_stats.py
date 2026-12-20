#!/usr/bin/env python3
"""DEV HELPER: fill player stats with random values so features can be developed against realistic data.

Usage:
    python3 tools/randomize_stats.py [--force] [--seed N] [--include-goalkeeper-stats]

Default: only stats that are still blank are filled (scores you set by hand are kept).
  --force   overwrite everything, including scores you already set
  --seed N  reproducible values
  --include-goalkeeper-stats   also fill gk_goalkeeping / gk_foot for goalkeepers
"""
import os
import random
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import server  # noqa: E402

OUTFIELD = ["attack", "defense", "physicality", "selfishness"]
KEEPER = ["goalkeeping", "foot"]
KEY_PLAYER_CHANCE = 0.2   # roughly 1 in 5 players is a key player


def main():
    force = "--force" in sys.argv
    with_gk = "--include-goalkeeper-stats" in sys.argv
    seed = None
    if "--seed" in sys.argv:
        seed = int(sys.argv[sys.argv.index("--seed") + 1])
    rng = random.Random(seed)

    with server.storage_lock():            # same lock as the web app: no interleaved writes
        players = server.load_players()
        filled = 0
        for p in players:
            is_keeper = p["role"] == "goalkeeper"
            stats = KEEPER if (is_keeper and with_gk) else [] if is_keeper else OUTFIELD
            for stat in stats:
                if force or p[stat] is None:
                    p[stat] = rng.randint(1, 10)
                    filled += 1
            if not is_keeper and (force or not p["key_player"]):
                p["key_player"] = rng.random() < KEY_PLAYER_CHANCE
        server.save_players(players)

    keys = sum(1 for p in players if p["key_player"])
    print("Filled %d scores for %d people (%d key players)." % (filled, len(players), keys))


if __name__ == "__main__":
    main()
