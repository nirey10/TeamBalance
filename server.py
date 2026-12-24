#!/usr/bin/env python3
"""TeamBalance - tiny web server using CSV files as the database.

Run:  python3 server.py   then open http://127.0.0.1:8000
      HOST=0.0.0.0 python3 server.py   also reachable from a phone on the same Wi-Fi (no login: anyone on the network can edit)
No third-party dependencies required.
"""
import contextlib
import csv
import hashlib
import hmac
import io
import json
import mimetypes
import signal
import socket
import os
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, urlparse

import listparse

try:
    import fcntl  # POSIX (macOS / Linux): cross-process file locking
except ImportError:  # pragma: no cover (Windows)
    fcntl = None

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
# Where the CSVs live. Docker sets TEAMBALANCE_DATA_DIR=/data (a persistent volume); locally it is ./data.
DATA_DIR = os.environ.get("TEAMBALANCE_DATA_DIR") or os.path.join(BASE_DIR, "data")
LOCK_FILE = os.path.join(DATA_DIR, ".lock")
PLAYERS_CSV = os.path.join(DATA_DIR, "players.csv")
SETTINGS_CSV = os.path.join(DATA_DIR, "settings.csv")

# Column names in players.csv. Goalkeeper-only stats carry a "gk_" prefix.
PLAYER_FIELDS = [
    "id", "name", "role",
    "gk_goalkeeping", "gk_foot",                                   # goalkeeper stats
    "attack", "defense", "physicality", "selfishness",             # player stats
    "key_player",
    "position",                                                    # all / attack (attack only) / defense (defense only)
]
# internal / API field name -> CSV column name (only where they differ)
CSV_COLUMN = {"goalkeeping": "gk_goalkeeping", "foot": "gk_foot"}
SCORE_FIELDS = ["goalkeeping", "foot", "attack", "defense", "physicality", "selfishness"]
DEFAULT_SETTINGS = {"num_teams": 2, "team_size": 5}
POSITIONS = ("all", "attack", "defense")
# Bump whenever the player fields change. The page refuses to save when the server reports another number
# (an old server would silently drop fields it doesn't know, e.g. "position").
API_VERSION = 3

# Login (one shared account). Override with the TEAMBALANCE_USER / TEAMBALANCE_PASSWORD environment variables.
AUTH_USER = os.environ.get("TEAMBALANCE_USER") or "nbz"
AUTH_PASSWORD = os.environ.get("TEAMBALANCE_PASSWORD") or "nbz8080"
SESSION_COOKIE = "tb_session"
SESSION_DAYS = 365
# Sessions are signed with a key derived from the credentials: changing the password logs everybody out.
SESSION_KEY = hashlib.sha256(("teambalance\0%s\0%s" % (AUTH_USER, AUTH_PASSWORD)).encode("utf-8")).digest()
# Reachable without logging in (the phone fetches the manifest/icons without cookies).
PUBLIC_PATHS = {"/login", "/login.html", "/api/login", "/api/logout", "/api/health",
                "/manifest.webmanifest", "/sw.js", "/favicon.ico"}

_thread_lock = threading.RLock()
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("text/javascript", ".js")


@contextlib.contextmanager
def storage_lock():
    """Exclusive lock for a whole read-modify-write cycle.

    Works across threads AND processes (the web server and tools/import_players.py),
    so two writers can never interleave. Wrap every load+save in this.
    """
    os.makedirs(DATA_DIR, exist_ok=True)
    with _thread_lock:
        with open(LOCK_FILE, "a") as fh:
            if fcntl:
                fcntl.flock(fh, fcntl.LOCK_EX)
            try:
                yield
            finally:
                if fcntl:
                    fcntl.flock(fh, fcntl.LOCK_UN)


# ---------- helpers ----------
def clamp_score(value):
    """1-10, or None when the score is unset (blank in the CSV)."""
    try:
        return max(1, min(10, int(float(value))))
    except (TypeError, ValueError):
        return None


def to_bool(value):
    return str(value).strip().lower() in ("1", "true", "yes", "y", "on")


def clean_position(value):
    """'attack' / 'defense' = plays only there; anything else (blank, old CSVs) = 'all'."""
    v = str(value or "").strip().lower()
    return v if v in POSITIONS else "all"


def duplicate_name(players):
    """First name used by two people (trimmed, case-insensitive; blank names are ignored), else None."""
    seen = set()
    for p in players:
        name = str((p or {}).get("name") or "").strip()
        key = name.casefold()
        if key and key in seen:
            return name
        seen.add(key)
    return None


def clean_player(raw):
    p = {
        "id": str(raw.get("id") or "").strip(),
        "name": str(raw.get("name") or "").strip()[:60],
        "role": "goalkeeper" if raw.get("role") == "goalkeeper" else "player",
        "key_player": to_bool(raw.get("key_player")),
        "position": clean_position(raw.get("position")),
    }
    for f in SCORE_FIELDS:
        p[f] = clamp_score(raw.get(f))
    return p


def atomic_write_csv(path, fieldnames, rows):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(rows)
            fh.flush()
            os.fsync(fh.fileno())          # data is on disk before the swap
        os.replace(tmp, path)              # atomic: readers see the old or the new file, never half
        dir_fd = os.open(os.path.dirname(path), os.O_RDONLY)
        try:
            os.fsync(dir_fd)               # make the rename itself durable
        finally:
            os.close(dir_fd)
    except Exception:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


# ---------- storage ----------
def load_players_versioned():
    """(players, version). The version is a hash of the file content, used to detect stale writes."""
    if not os.path.exists(PLAYERS_CSV):
        return [], "empty"
    with open(PLAYERS_CSV, "rb") as fh:
        raw = fh.read()
    rows = csv.DictReader(io.StringIO(raw.decode("utf-8"), newline=""))
    players = []
    for r in rows:
        if not r.get("id"):
            continue
        for field, column in CSV_COLUMN.items():       # accept new "gk_*" and old unprefixed headers
            r[field] = r.get(column) if r.get(column) not in (None, "") else r.get(field)
        players.append(clean_player(r))
    return players, hashlib.sha1(raw).hexdigest()


def load_players():
    return load_players_versioned()[0]


def players_version():
    return load_players_versioned()[1]


def save_players(players):
    rows = []
    for p in players:
        cp = clean_player(p)
        if not cp["id"]:
            continue
        cp["key_player"] = "true" if cp["key_player"] else "false"
        for field, column in CSV_COLUMN.items():
            cp[column] = cp.pop(field)
        rows.append(cp)
    atomic_write_csv(PLAYERS_CSV, PLAYER_FIELDS, rows)


def clean_settings(raw):
    out = {}
    for key, default in DEFAULT_SETTINGS.items():
        try:
            out[key] = max(1, min(50, int(raw.get(key, default))))
        except (TypeError, ValueError):
            out[key] = default
    return out


def load_settings():
    settings = dict(DEFAULT_SETTINGS)
    if os.path.exists(SETTINGS_CSV):
        with open(SETTINGS_CSV, newline="", encoding="utf-8") as fh:
            for r in csv.DictReader(fh):
                if r.get("key") in DEFAULT_SETTINGS:
                    settings[r["key"]] = r.get("value")
    return clean_settings(settings)


def save_settings(settings):
    s = clean_settings(settings)
    atomic_write_csv(SETTINGS_CSV, ["key", "value"], [{"key": k, "value": v} for k, v in s.items()])
    return s


# ---------- login ----------
def make_session(now=None):
    expires = int(now or time.time()) + SESSION_DAYS * 86400
    sig = hmac.new(SESSION_KEY, str(expires).encode(), hashlib.sha256).hexdigest()
    return "%d.%s" % (expires, sig)


def valid_session(token, now=None):
    try:
        expires, sig = token.split(".", 1)
        good = hmac.new(SESSION_KEY, expires.encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(sig, good) and int(expires) > (now or time.time())
    except (AttributeError, ValueError):
        return False


def check_credentials(user, password):
    ok_user = hmac.compare_digest(str(user).strip().casefold().encode(), AUTH_USER.casefold().encode())
    ok_pass = hmac.compare_digest(str(password).encode(), AUTH_PASSWORD.encode())
    return ok_user and ok_pass


# ---------- HTTP ----------
class Handler(BaseHTTPRequestHandler):
    server_version = "TeamBalance/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send_json(self, data, status=200):
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _cookie(self, name):
        for part in (self.headers.get("Cookie") or "").split(";"):
            key, _, value = part.strip().partition("=")
            if key == name:
                return value
        return None

    def _set_session_cookie(self, value, max_age):
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
        self.send_header("Set-Cookie", "%s=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Lax%s"
                         % (SESSION_COOKIE, value, max_age, secure))

    def _authorized(self, path):
        """True if the request may go on; otherwise answers 401 (API) or redirects to the login page."""
        if path in PUBLIC_PATHS or path.startswith("/icons/") or valid_session(self._cookie(SESSION_COOKIE)):
            return True
        if path.startswith("/api/"):
            self._send_json({"error": "login required"}, 401)
        else:
            self.send_response(302)
            self.send_header("Location", "/login?next=" + quote(self.path, safe=""))
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
        return False

    def _login(self, payload):
        payload = payload if isinstance(payload, dict) else {}
        if not check_credentials(payload.get("user", ""), payload.get("password", "")):
            time.sleep(1)   # slows down password guessing
            return self._send_json({"error": "Wrong username or password"}, 401)
        body = json.dumps({"ok": True}).encode("utf-8")
        self.send_response(200)
        self._set_session_cookie(make_session(), SESSION_DAYS * 86400)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _logout(self):
        self.send_response(200)
        self._set_session_cookie("", 0)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"{}")

    def _read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 5 * 1024 * 1024:
            raise ValueError("payload too large")
        return json.loads(self.rfile.read(length).decode("utf-8") or "null")

    def do_GET(self):
        path = urlparse(self.path).path
        if not self._authorized(path):
            return
        if path == "/login" and valid_session(self._cookie(SESSION_COOKIE)):
            self.send_response(302)
            self.send_header("Location", "/")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/api/health":
            return self._send_json({"ok": True})
        if path == "/api/state":
            with storage_lock():
                players, version = load_players_versioned()
                return self._send_json({"players": players, "version": version, "settings": load_settings(),
                                        "api": API_VERSION})
        self._serve_static(path)

    def do_PUT(self):
        path = urlparse(self.path).path
        if not self._authorized(path):
            return
        try:
            payload = self._read_json()
            if path == "/api/players":
                if not isinstance(payload, dict) or not isinstance(payload.get("players"), list):
                    raise ValueError("expected {version, players}")
                if payload.get("api") != API_VERSION:
                    return self._send_json({"error": "outdated", "api": API_VERSION}, 426)
                dup = duplicate_name(payload["players"])
                if dup:
                    raise ValueError(f"a player named '{dup}' already exists")
                with storage_lock():
                    # Reject writes based on an out-of-date copy (changed by another tab / the import tool).
                    if payload.get("version") != players_version():
                        return self._send_json({"error": "conflict", "version": players_version()}, 409)
                    save_players(payload["players"])
                    return self._send_json({"ok": True, "version": players_version()})
            if path == "/api/settings":
                if not isinstance(payload, dict):
                    raise ValueError("expected an object")
                with storage_lock():
                    saved = save_settings(payload)
                return self._send_json(saved)
        except (ValueError, json.JSONDecodeError) as exc:
            return self._send_json({"error": str(exc)}, 400)
        self._send_json({"error": "not found"}, 404)

    def do_POST(self):
        path = urlparse(self.path).path
        if not self._authorized(path):
            return
        try:
            payload = self._read_json()
            if path == "/api/login":
                return self._login(payload)
            if path == "/api/logout":
                return self._logout()
            if path == "/api/parse":
                text = payload.get("text") if isinstance(payload, dict) else None
                if not isinstance(text, str):
                    raise ValueError("expected {text}")
                entries = listparse.parse_entries(text)
                return self._send_json({
                    "found_marker": listparse.MARKER in text,
                    "players": entries,                       # [{name, temporary}]
                    "names": [e["name"] for e in entries],
                })
        except (ValueError, json.JSONDecodeError) as exc:
            return self._send_json({"error": str(exc)}, 400)
        self._send_json({"error": "not found"}, 404)

    def _serve_static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        elif path == "/login":
            path = "/login.html"
        full = os.path.realpath(os.path.join(STATIC_DIR, path.lstrip("/")))
        if not full.startswith(os.path.realpath(STATIC_DIR) + os.sep) or not os.path.isfile(full):
            self.send_error(404, "Not found")
            return
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as fh:
            body = fh.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text/") or ctype.endswith("javascript") else ""))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)


def lan_ip():
    """This computer's address on the local network (for opening the app from a phone)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


def main():
    with storage_lock():   # make sure data/settings.csv exists from the first run
        if not os.path.exists(SETTINGS_CSV):
            save_settings(load_settings())
    port = int(os.environ.get("PORT", sys.argv[1] if len(sys.argv) > 1 else 8000))
    host = os.environ.get("HOST", "127.0.0.1")
    httpd = ThreadingHTTPServer((host, port), Handler)
    # "docker stop" sends SIGTERM; as PID 1 Python would ignore it, so stop cleanly (writes are atomic anyway)
    def stop(_signum, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, stop)
    print("TeamBalance running at http://127.0.0.1:%d  (Ctrl+C to stop)" % port)
    if host in ("0.0.0.0", ""):
        print("On your phone (same Wi-Fi): http://%s:%d" % (lan_ip(), port))
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nBye!")


if __name__ == "__main__":
    main()
