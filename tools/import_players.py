#!/usr/bin/env python3
"""Import PERMANENT players from a pasted attendance list (e.g. a WhatsApp message) into data/players.csv.

Usage:
    python3 tools/import_players.py [--replace] [--dry-run] < pasted_text.txt

Parsing rules live in listparse.py (shared with the web app). In short: the list starts after
"רשימה עדכנית" and ends at the next headline (e.g. "מזמינים"); only the Hebrew name is kept ("גופיות" and
notes in parentheses are stripped); free slots are skipped. Temporary guests ("חבר עידו") are NOT stored -
they only exist in the web app for the day's teams.

Default mode only ADDS new names (existing players keep their stats).
--replace makes the list exactly the pasted one (stats of kept players are preserved).
"""
import os
import re
import sys
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import server  # noqa: E402  (reuses the CSV storage code)

from listparse import MARKER, clean_name, parse, parse_entries  # noqa: E402


def main():
    replace = "--replace" in sys.argv
    dry = "--dry-run" in sys.argv
    text = sys.stdin.read()
    if MARKER not in text:
        sys.exit('No "%s" found in the pasted text - nothing imported.' % MARKER)
    names = parse(text)
    guests = [e["name"] for e in parse_entries(text) if e["temporary"]]

    with server.storage_lock():   # no other writer can interleave between load and save
        players = server.load_players()
        renamed = []
        for p in players:                      # normalise existing names (e.g. "ניר הרגיל" -> "ניר")
            fixed = clean_name(p["name"])
            if fixed and fixed != p["name"]:
                renamed.append((p["name"], fixed))
                p["name"] = fixed
        by_name = {p["name"]: p for p in players}

        added = [n for n in names if n not in by_name]
        result = list(players)
        for n in added:
            result.append({"id": uuid.uuid4().hex[:12], "name": n, "role": "player", "key_player": False, "position": "all",
                           **{k: None for k in server.SCORE_FIELDS}})
        removed = []
        if replace:
            keep = set(names)
            removed = [p["name"] for p in result if p["name"] not in keep and p["role"] != "goalkeeper"]
            result = [p for p in result if p["name"] in keep or p["role"] == "goalkeeper"]

        print("Parsed %d names: %s" % (len(names), ", ".join(names)))
    if guests:
        print("Guests (temporary, not stored): %s" % ", ".join(guests))
        print("Added   (%d): %s" % (len(added), ", ".join(added) or "-"))
        print("Renamed (%d): %s" % (len(renamed), ", ".join("%s -> %s" % r for r in renamed) or "-"))
        if replace:
            print("Removed (%d): %s" % (len(removed), ", ".join(removed) or "-"))
        print("Total players now: %d%s" % (len(result), "  [dry run, nothing saved]" if dry else ""))
        if not dry:
            server.save_players(result)


if __name__ == "__main__":
    main()
