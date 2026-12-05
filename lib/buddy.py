#!/usr/bin/env python3
# What the scripts in bin/ share: where Omarchy-Buddy keeps its files and
# private files (the state holds commands, questions and messages: only the
# user may read it).
#
#   python3 lib/buddy.py news MODE  move news.json where "Verlauf speichern"
#                                   (full, noText, off) wants it (the island
#                                   runs this when the setting changes)

import fcntl
import json
import os
import stat
import sys
import time

HOME = os.path.expanduser("~")
STATE_HOME = os.environ.get("XDG_STATE_HOME") or os.path.join(HOME, ".local/state")
CONFIG_HOME = os.environ.get("XDG_CONFIG_HOME") or os.path.join(HOME, ".config")
RUNTIME = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"

STATE_DIR = os.path.join(STATE_HOME, "omarchy-buddy")
RUN_DIR = os.path.join(RUNTIME, "omarchy-buddy")
CONFIG_DIR = os.path.join(CONFIG_HOME, "omarchy-buddy")
CONFIG = os.path.join(CONFIG_DIR, "config.json")

NEWS = os.path.join(STATE_DIR, "news.json")
NEWS_RAM = os.path.join(RUN_DIR, "news.json")  # "Verlauf: gar nicht": only in memory (tmpfs)
NEWS_KEEP = 100
NEWS_DAYS = 7  # #397: what happened longer ago goes (IslandLogic.newsKeepDays)
FOR_YOU_SECONDS = 25 * 3600  # "Für dich" holds an item up to a day after the hour it arrived in (IslandLogic.forYouSince)
POPUP_ONLY_SECONDS = 60  # say --popup-only: long enough for the island to read it
TEST_KEY = "buddy-test-"  # tests/gallery's items; they do not count against NEWS_KEEP
SAY = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "bin", "omarchy-buddy-say")


def urlopen(url, timeout, agent="omarchy-buddy", headers=None, data=None):
    """urllib's urlopen, except that a redirect's body is never read: urllib
    reads all of it, unbounded, before it follows (catalog review, #230).
    headers (Authorization …) go to url only, never on to a redirect's target;
    data makes it a POST."""
    import urllib.request  # only the network checks need it

    class Redirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            fp.close()  # urllib's fp.read() then returns b""
            return super().redirect_request(req, fp, code, msg, headers, newurl)
    req = urllib.request.Request(url, data, headers={"User-Agent": agent})
    for k, v in (headers or {}).items():
        req.add_unredirected_header(k, v)
    return urllib.request.build_opener(Redirect).open(req, timeout=timeout)


def claude_account():
    """The Claude account this process runs as: "" for the main one
    (~/.claude), else its home. Omarchy 4.5 gives each further subscription
    its own CLAUDE_CONFIG_DIR (omarchy agent account)."""
    home = os.environ.get("CLAUDE_CONFIG_DIR") or ""
    home = os.path.normpath(os.path.expanduser(home)) if home else ""
    return "" if home in ("", os.path.join(HOME, ".claude")) else home


def account_limits(usage, account):
    """The rate limits usage.json holds for this account (omarchy-buddy-statusline)."""
    if not isinstance(usage, dict):
        return {}
    if account:
        usage = (usage.get("accounts") or {}).get(account)
    limits = usage.get("limits") if isinstance(usage, dict) else None
    return limits if isinstance(limits, dict) else {}


def private_dir(path):
    os.makedirs(path, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)


def private_open(path):
    """open(path, "w"), readable by the user only (an existing file too)."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.fchmod(fd, 0o600)
    return os.fdopen(fd, "w")


def open_regular(path, mode="r", **kw):
    """open(path) for reading, but only a regular file and without ever
    waiting: where an event, a repository or the config names the path, it
    can be a FIFO or a device, and a plain open() of one blocks for good
    (#444). OSError for anything else than a regular file."""
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY | os.O_CLOEXEC)
    if not stat.S_ISREG(os.fstat(fd).st_mode):  # (on the open file: a check before open() could be outrun)
        os.close(fd)
        raise OSError(f"not a regular file: {path}")
    return os.fdopen(fd, mode, **kw)


def config():
    """config.json as a dict; {} when it is missing, broken or no object."""
    try:
        with open(CONFIG) as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def agent_off(agent):
    """agents.NAME false in config.json (the island's switch, #158): the setup
    leaves its hooks out, the hook drops what still comes from it."""
    agents = config().get("agents")
    return isinstance(agents, dict) and agents.get(agent) is False


def history_mode():
    """ "Verlauf speichern" from config.json (NoteLogic.historyModes)."""
    mode = config().get("history")
    return mode if mode in ("full", "noText", "off") else "full"


def read_news(path):
    try:
        with open(path) as f:
            items = json.load(f)
        return [i for i in items if isinstance(i, dict)] if isinstance(items, list) else []
    except (OSError, ValueError):
        return []


def save_json(path, data, **dump):
    """data as JSON into path, at once (path.tmp, then replaced), the user's alone."""
    private_dir(os.path.dirname(path))
    tmp = path + ".tmp"
    with private_open(tmp) as f:
        json.dump(data, f, **dump)
    os.replace(tmp, path)


def news_lock():
    private_dir(STATE_DIR)
    return private_open(os.path.join(STATE_DIR, "lock"))


def popup_only(item):
    """An item meant only for a pop-up (say --popup-only). Finished agent runs
    written before #173 carry no flag: done-… keys at level good."""
    return bool(item.get("popup_only")) or (str(item.get("key", "")).startswith("done-") and item.get("level") == "good")


def news_kept(items, now):
    """items without what happened more than NEWS_DAYS ago ("happened", else
    the arrival "time"), except while "Für dich" may still show it (#373: an
    item that arrives late)."""
    cut, since = now - NEWS_DAYS * 86400, now - FOR_YOU_SECONDS
    return [i for i in items if float(i.get("happened") or i.get("time") or 0) >= cut or float(i.get("time") or 0) > since]


def place_news(mode, add=None, drop_key=""):
    """Under the lock: the news from both places (disk and memory) into the
    one the mode wants, the other emptied; "noText" drops the private text
    (prompt, command) of older items. add: one more item; drop_key: without
    the items with this key (say --replace). Times are unique, so an item in
    both places counts once. Pop-up-only items go after a minute, the others
    after NEWS_DAYS (news_kept)."""
    old = time.time() - POPUP_ONLY_SECONDS
    items = {i.get("time", 0): i for i in read_news(NEWS) + read_news(NEWS_RAM)
             if not (popup_only(i) and float(i.get("time") or 0) < old) and not (drop_key and i.get("key") == drop_key)}
    if add:
        items[add["time"]] = add
    items = sorted(news_kept(items.values(), time.time()), key=lambda i: i.get("time", 0))
    test = [i for i in items if str(i.get("key", "")).startswith(TEST_KEY)]
    items = sorted([i for i in items if i not in test][-NEWS_KEEP:] + test, key=lambda i: i.get("time", 0))
    if mode == "noText":
        for i in items:
            if i.pop("private", False):
                i["body"] = ""
    if mode == "off":
        save_json(NEWS_RAM, items, ensure_ascii=False)
        if os.path.exists(NEWS):
            save_json(NEWS, [], ensure_ascii=False)
    else:
        save_json(NEWS, items, ensure_ascii=False)
        if os.path.exists(NEWS_RAM):
            os.remove(NEWS_RAM)


EVENT_TIME_MIN = 946684800  # 2000-01-01: anything earlier is a typo, not an event


def event_time(text, now):
    """say --time: when something happened, as unix time. Takes epoch seconds
    or ISO 8601 ("2026-11-17T14:05", "…Z", "…+01:00", a date alone; without a
    zone: local time). The future is cut to now; nonsense raises ValueError."""
    text = str(text).strip()
    try:
        when = float(text)
    except ValueError:
        from datetime import datetime
        when = datetime.fromisoformat(text).timestamp()
    if not EVENT_TIME_MIN <= when < float("inf"):  # NaN fails both
        raise ValueError(f"no time: {text}")
    return min(when, now)


def say(title, body="", source="buddy", level="info", url="", key="", window="", orca=False,
        orca_terminal="", orca_pane="", watched=False, quiet=False, private=False, action="",
        popup_only=False, happened=None, replace=False):
    """A news item into news.json (see bin/omarchy-buddy-say). False if one
    with the same key is listed already, unless replace: then the new item
    takes the old one's place. private: the body holds the user's
    text (prompt, command), which "Verlauf: ohne Text" drops. action: what a
    click does inside the island ("updates": bin/omarchy-buddy-update).
    happened: when it happened (unix time), if that was before now. It is a
    second field: "time" stays the arrival, which is the item's id and what
    unread, the pop-up and "Für dich" go by (#373), so an item that arrives
    late is still new; the island shows and sorts by "happened"."""
    mode = history_mode()
    with news_lock() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        items = read_news(NEWS) + read_news(NEWS_RAM)
        if key and not replace and any(i.get("key") == key for i in items):
            return False
        now = time.time()
        # Keep times unique so the island can tell items apart by time.
        if items and max(i.get("time", 0) for i in items) >= now:
            now = max(i.get("time", 0) for i in items) + 0.001
        item = {"time": now, "source": source, "level": level, "title": title, "body": body}
        # Only the fields that are set, flags as true.
        optional = {"url": url, "key": key, "window": window, "orca": bool(orca), "orca_terminal": orca_terminal,
                    "orca_pane": orca_pane, "watched": bool(watched), "quiet": bool(quiet), "private": bool(private),
                    "action": action, "popup_only": bool(popup_only)}
        item.update({k: v for k, v in optional.items() if v})
        if happened and happened < now - 60:  # within the last minute is "now"
            item["happened"] = happened
        place_news(mode, item, key if replace else "")
    return True


def newest_per_slot(items, slot):
    """items without the older ones of each slot: slot(item) names what only
    the newest (by arrival) stays of, "" for an item that always stays."""
    newest = {}
    for i in items:
        s = slot(i)
        if s and (s not in newest or i.get("time", 0) >= newest[s].get("time", 0)):
            newest[s] = i
    return [i for i in items if not slot(i) or newest[slot(i)] is i]


def filter_news(keep):
    """Takes items out of the news: keep(items) → the ones that stay."""
    with news_lock() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for path in (NEWS, NEWS_RAM):
            items = read_news(path)
            kept = keep(items)
            if len(kept) != len(items):
                save_json(path, kept, ensure_ascii=False)


def listed(key):
    """The newest news item with this key, None without one."""
    items = [i for i in read_news(NEWS) + read_news(NEWS_RAM) if i.get("key") == key]
    return max(items, key=lambda i: i.get("time", 0), default=None)


def retitle(key, title):
    """A new title for the items with this key, in place: the time (the
    item's id) stays, so nothing pops up and read stays read (#410)."""
    with news_lock() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for path in (NEWS, NEWS_RAM):
            items = read_news(path)
            hits = [i for i in items if i.get("key") == key and i.get("title") != title]
            for i in hits:
                i["title"] = title
            if hits:
                save_json(path, items, ensure_ascii=False)


def news_done(item):
    """The user has read the news item or dealt with it, as the island keeps
    it in ui.json (Prefs.qml): up to lastRead, or its time among readIds/doneIds."""
    try:
        with open(os.path.join(STATE_DIR, "ui.json")) as f:
            ui = json.load(f)
        when = item.get("time", 0)
        return when <= float(ui.get("lastRead") or 0) or any(
            when in (ui.get(k) or {}).values() for k in ("readIds", "doneIds"))
    except (OSError, ValueError, TypeError, AttributeError):
        return False


def unsay(key):
    """Takes the items with this key out of the news again (a state that is
    over, like pending updates)."""
    with news_lock() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for path in (NEWS, NEWS_RAM):
            items = read_news(path)
            kept = [i for i in items if i.get("key") != key]
            if len(kept) != len(items):
                save_json(path, kept, ensure_ascii=False)


if __name__ == "__main__":
    if sys.argv[1:2] == ["news"] and sys.argv[2:] in (["full"], ["noText"], ["off"]):
        with news_lock() as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            place_news(sys.argv[2])
    else:
        print("usage: buddy.py news full|noText|off", file=sys.stderr)
