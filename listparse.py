"""Parsing of pasted attendance lists (WhatsApp style, Hebrew).

Single source of truth, used by the web app (POST /api/parse) and tools/import_players.py.

Ground rules
  * The list starts after a line containing "רשימה עדכנית" (with or without ** / *** around it).
  * Only numbered lines ("12.נס") are names. The list ENDS at the next headline
    (e.g. "**מזמינים**", "מי עוד"): names below it are not read. Blank and emoji-only lines are ignored.
  * Only the Hebrew name is kept: no numbers, no "?", no notes in parentheses, no "גופיות".
  * Free slots ("פנוי") are skipped.
  * A name with the word "חבר" ("חבר עידו") is a TEMPORARY guest: he plays today, but is not a
    permanent player and has no scores. Several guests may share a name ("חבר עידו", "חבר עידו 2").
  * Permanent names are unique.
"""
import re

MARKER = "רשימה עדכנית"
FREE_SLOTS = {"פנוי", "פנויה", "פנויים"}
ALIASES = {"ניר הרגיל": "ניר"}                 # pasted name -> real name
SHIRTS = re.compile(r"גופיות|גופיה")           # "bibs" note, stripped wherever it appears
GUEST = re.compile(r"(^|\s)חבר(ה|ים)?(\s|$)")  # the word "חבר" -> temporary guest
NUMBERED = re.compile(r"^[\s*_~]*\d+\s*[.)\-:]+\s*(.*)$")
HAS_TEXT = re.compile(r"[A-Za-z0-9\u0590-\u05FF]")


def clean_entry(raw):
    """(name, temporary) for one numbered line, or None if there is no usable name (e.g. a free slot)."""
    name = re.sub(r"\s*[\(\[].*?[\)\]]", "", raw)                 # drop "(גופיות)" style notes
    name = SHIRTS.sub("", name)
    name = re.sub(r"[^\u0590-\u05FF\s'\"״׳-]", "", name)          # keep Hebrew letters only
    name = re.sub(r"\s+", " ", name).strip(" -'\"")
    if not name or name in FREE_SLOTS:
        return None
    return ALIASES.get(name, name), bool(GUEST.search(name))


def clean_name(raw):
    """Name of a PERMANENT player, or None (free slot / temporary guest)."""
    entry = clean_entry(raw)
    return entry[0] if entry and not entry[1] else None


def parse_entries(text):
    """[{"name", "temporary"}] in list order. Permanent names are unique; guests with the same
    name get a number ("חבר עידו", "חבר עידו 2")."""
    entries, seen, guest_count, active = [], set(), {}, False
    for line in text.splitlines():
        if MARKER in line:
            active = True
            continue
        if not active:
            continue
        m = NUMBERED.match(line)
        if not m:
            if HAS_TEXT.search(line):      # another headline -> the list is over
                active = False
            continue                       # blank / emoji-only line
        entry = clean_entry(m.group(1))
        if not entry:
            continue
        name, temporary = entry
        if temporary:
            guest_count[name] = guest_count.get(name, 0) + 1
            if guest_count[name] > 1:
                name = "%s %d" % (name, guest_count[name])
        elif name in seen:
            continue
        seen.add(name)
        entries.append({"name": name, "temporary": temporary})
    return entries


def parse(text):
    """Names of the permanent players only (what the import tool stores)."""
    return [e["name"] for e in parse_entries(text) if not e["temporary"]]
