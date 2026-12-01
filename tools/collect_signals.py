#!/usr/bin/env python3
"""
Collects official WoW: Forever news signals (iteration 5, step 5.1).

Source: Blizzard's own World of Warcraft forums (EU and US). They run Discourse, whose public
JSON needs no account and no key. Signals only: nothing here is used as item data (item names
and classes keep coming from the Battle.net API; matching mentions to items is step 5.3).

Each run:
  * finds the forum categories for WoW: Forever and the Blizzard staff groups (from /site.json)
  * saves forum activity for those categories: one row per topic that changed since the last run
    (posts, views, likes), so community attention can be counted over time
  * finds Blizzard staff ("blue") posts about WoW: Forever: hotfix lists, patch and development notes,
    announcements; saves their text, and every later edit as a new version (hotfix lists are edited
    in place as new fixes go out, so an edit is an event)
  * appends one row per new post or edit to signals/events.csv, with the lines that were added

Files (all public data, committed to the repo):
  signals/official/<forum>-<post_id>.json   blue post with all versions of its text
  signals/events.csv                        seen_utc, forum, kind, event_utc, post_id, topic_id, topic_title, author, added_lines, url
  signals/events.jsonl                      the same events with the added text
  signals/topics_<forum>.csv                latest numbers for every WoW: Forever topic seen
  signals/activity/YYYY/MM/DD.csv.gz        topic numbers each time they changed
  signals/runs.csv                          one row per run
  signals/state.json                        what was seen last run

Standard library only. First run reaches back to SINCE (default 2026-10-28, a week before launch).
"""
import csv
import gzip
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path

FORUMS = {
    "eu": "https://eu.forums.blizzard.com/en/wow",
    "us": "https://us.forums.blizzard.com/en/wow",
}
OUT = Path(os.environ.get("SIGNALS_DIR", "signals"))
SINCE = os.environ.get("SIGNALS_SINCE", "2026-10-28")
SEARCHES = ["Forever Hotfixes", "Forever Patch Notes", "Forever Development Notes", "Forever Known Issues"]
MAX_PAGES = int(os.environ.get("SIGNALS_MAX_PAGES", "40"))       # topic-list pages per category per run
MAX_TOPIC_POSTS = 600                                             # posts read from one topic
RECHECK_DAYS = 21                                                 # blue posts re-read for edits this long after their last change
BUDGET_SECONDS = int(os.environ.get("SIGNALS_BUDGET", "900"))
PAUSE = 0.4
UA = "wowforeverAH-signals/1.0 (+https://github.com/bolljohan1234/wowforeverAH)"
BLUE_RE = re.compile(r"blizz", re.I)
FOREVER_RE = re.compile(r"\bforever\b", re.I)

EVENT_HEADER = ["seen_utc", "forum", "kind", "event_utc", "post_id", "topic_id", "topic_title", "author", "added_lines", "url"]
TOPIC_HEADER = ["topic_id", "category_id", "title", "created_utc", "last_posted_utc", "posts", "views", "likes", "blue_in_thread"]
ACT_HEADER = ["seen_utc", "forum", "topic_id", "posts", "views", "likes"]
RUN_HEADER = ["run_utc", "result", "forums_ok", "categories", "topics_changed", "blue_posts", "new_events", "requests", "seconds", "note"]

STARTED = time.time()
REQUESTS = 0
NOW = datetime.now(timezone.utc)
NOW_S = NOW.strftime("%Y-%m-%dT%H:%M:%SZ")


class OutOfTime(Exception):
    pass


def get(url, retries=3):
    global REQUESTS
    if time.time() - STARTED > BUDGET_SECONDS:
        raise OutOfTime()
    for attempt in range(retries):
        REQUESTS += 1
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.loads(r.read().decode("utf-8"))
            time.sleep(PAUSE)
            return data
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < retries - 1:
                wait = min(60, int(e.headers.get("Retry-After") or 10))
                print(f"  rate limited, waiting {wait}s")
                time.sleep(wait)
                continue
            if e.code in (500, 502, 503, 504) and attempt < retries - 1:
                time.sleep(5 * (attempt + 1))
                continue
            raise
        except (urllib.error.URLError, TimeoutError):
            if attempt < retries - 1:
                time.sleep(5 * (attempt + 1))
                continue
            raise


def iso(s):
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc)
    except ValueError:
        return None


def zstr(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ") if dt else ""


class _Text(HTMLParser):
    """Discourse 'cooked' HTML to plain lines; list items become '- ' lines, nesting as two spaces."""
    def __init__(self):
        super().__init__()
        self.lines, self.cur, self.depth, self.skip = [], [], 0, 0

    def flush(self):
        raw = "".join(self.cur)
        indent = re.match(r"^( *- )?", raw).group(0) or ""
        t = re.sub(r"\s+", " ", raw[len(indent):]).strip()
        if t:
            self.lines.append(indent + t)
        self.cur = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style") or (tag == "aside"):
            self.skip += 1
        elif tag in ("ul", "ol"):
            self.flush(); self.depth += 1
        elif tag == "li":
            self.flush(); self.cur.append("  " * max(0, self.depth - 1) + "- ")
        elif tag in ("p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "div", "blockquote", "tr"):
            self.flush()

    def handle_endtag(self, tag):
        if tag in ("script", "style", "aside"):
            self.skip = max(0, self.skip - 1)
        elif tag in ("ul", "ol"):
            self.flush(); self.depth = max(0, self.depth - 1)
        elif tag in ("li", "p", "h1", "h2", "h3", "h4", "h5", "h6", "div", "blockquote", "tr"):
            self.flush()

    def handle_data(self, data):
        if not self.skip:
            self.cur.append(data)


def to_text(cooked):
    p = _Text()
    p.feed(cooked or "")
    p.flush()
    out = []
    for line in p.lines:
        line = html.unescape(line)
        if not line.strip("- ").strip():
            continue
        out.append(line.rstrip())
    return "\n".join(out)


def load_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return default


def append_csv(path, header, rows):
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    new = not path.exists()
    with open(path, "a", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        if new:
            w.writerow(header)
        w.writerows(rows)


def append_gz_csv(path, header, rows):
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    new = not path.exists()
    with gzip.open(path, "at", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        if new:
            w.writerow(header)
        w.writerows(rows)


def discover(base):
    """Forever categories (with their subcategories) and Blizzard staff groups, from /site.json."""
    site = get(f"{base}/site.json")
    cats = site.get("categories") or []
    forever = {c["id"] for c in cats if FOREVER_RE.search(c.get("name") or "") or "forever" in (c.get("slug") or "")}
    changed = True
    while changed:  # add subcategories of Forever categories
        changed = False
        for c in cats:
            if c.get("parent_category_id") in forever and c["id"] not in forever:
                forever.add(c["id"]); changed = True
    names = {c["id"]: c.get("name") for c in cats}
    groups = site.get("groups") or []
    blue = {g["id"]: g.get("name") for g in groups if BLUE_RE.search(g.get("name") or "") or BLUE_RE.search(g.get("flair_url") or "")}
    return forever, names, blue


def is_blue_post(p, blue_names):
    if p.get("staff") or p.get("admin"):
        return True
    for k in ("primary_group_name", "flair_name", "flair_group_name", "user_title"):
        v = p.get(k) or ""
        if v and (v in blue_names or BLUE_RE.search(v)):
            return True
    return False


def scan_categories(base, forum, forever, blue_ids, state, cutoff):
    """Pages through each Forever category, newest activity first, until older than cutoff."""
    seen_topics = state.setdefault("topics", {}).setdefault(forum, {})
    changed, candidates = [], set()
    for cid in sorted(forever):
        for page in range(MAX_PAGES):
            data = get(f"{base}/c/{cid}.json?page={page}")
            topics = (data.get("topic_list") or {}).get("topics") or []
            if not topics:
                break
            oldest = None
            for t in topics:
                last = iso(t.get("last_posted_at") or t.get("bumped_at"))
                oldest = last if oldest is None or (last and last < oldest) else oldest
                if t.get("pinned") and last and last < cutoff:
                    continue
                tid = str(t["id"])
                posters_blue = any((p.get("primary_group_id") in blue_ids) or (p.get("flair_group_id") in blue_ids)
                                   for p in t.get("posters") or [])
                row = [t["id"], t.get("category_id"), t.get("title", ""), zstr(iso(t.get("created_at"))), zstr(last),
                       t.get("posts_count", 0), t.get("views", 0), t.get("like_count", 0)]
                prev = seen_topics.get(tid)
                if prev is None or prev[:8] != row:
                    blue_flag = bool(posters_blue or (prev and prev[8]))
                    seen_topics[tid] = row + [blue_flag]
                    changed.append([NOW_S, forum, t["id"], row[5], row[6], row[7]])
                if posters_blue:
                    candidates.add(int(tid))
            if oldest and oldest < cutoff:
                break
    return changed, candidates


def group_posts(base, blue, forever, cutoff):
    """Recent posts by members of the Blizzard groups; keeps topics in Forever categories or with Forever in the title."""
    found = set()
    for gname in blue.values():
        before = None
        n_posts, oldest = 0, None
        for _ in range(25):
            url = f"{base}/groups/{urllib.parse.quote(gname)}/posts.json" + (f"?before_post_id={before}" if before else "")
            try:
                data = get(url)
            except urllib.error.HTTPError as e:
                print(f"  group {gname}: HTTP {e.code}")
                break
            posts = data if isinstance(data, list) else data.get("posts") or []
            if not posts:
                break
            n_posts += len(posts)
            oldest = posts[-1].get("created_at")
            for p in posts:
                cat = p.get("category_id") or (p.get("category") or {}).get("id")
                title = p.get("topic_title") or p.get("title") or ""
                if cat in forever or FOREVER_RE.search(title):
                    if p.get("topic_id"):
                        found.add(int(p["topic_id"]))
            last = posts[-1]
            if iso(last.get("created_at")) and iso(last["created_at"]) < cutoff:
                break
            nxt = last.get("id")
            if not nxt or nxt == before:
                break
            before = nxt
        print(f"  group {gname}: {n_posts} posts back to {oldest}, Forever topics so far: {len(found)}")
    return found


def search_topics(base, since_day):
    found = set()
    queries = [f"{q} in:title after:{since_day} order:latest" for q in SEARCHES] + [f'"{q}"' for q in SEARCHES]
    for q in queries:
        url = f"{base}/search.json?q=" + urllib.parse.quote(q)
        try:
            data = get(url)
        except urllib.error.HTTPError as e:
            print(f"  search '{q}': HTTP {e.code}")
            continue
        hits = [t for t in data.get("topics") or [] if FOREVER_RE.search(t.get("title") or "")]
        print(f"  search {q!r}: {len(data.get('topics') or [])} topics, {len(hits)} about Forever: "
              + "; ".join(f"{t['id']} {t.get('title','')[:40]}" for t in hits[:4]))
        for t in hits:
            found.add(int(t["id"]))
    return found


def read_topic_blue_posts(base, tid, blue_names, state_topic):
    """Returns (topic_title, category_id, [blue posts]) reading only posts not read before."""
    data = get(f"{base}/t/{tid}.json")
    title = data.get("title") or ""
    cat = data.get("category_id")
    stream = (data.get("post_stream") or {}).get("stream") or []
    posts = (data.get("post_stream") or {}).get("posts") or []
    done = set(state_topic.get("read", []))
    have = {p["id"] for p in posts}
    todo = [pid for pid in stream[:MAX_TOPIC_POSTS] if pid not in have and pid not in done]
    for i in range(0, len(todo), 20):
        chunk = todo[i:i + 20]
        q = "&".join(f"post_ids[]={pid}" for pid in chunk)
        more = get(f"{base}/t/{tid}/posts.json?{q}")
        posts += (more.get("post_stream") or {}).get("posts") or []
    blue = [p for p in posts if is_blue_post(p, blue_names)]
    if not blue and posts and re.search(r"hotfix|patch notes|development notes", title, re.I):
        f0 = posts[0]
        print("   first post:", {k: f0.get(k) for k in ("username", "user_title", "primary_group_name", "flair_name",
                                                       "flair_group_id", "staff", "moderator", "trust_level")})
    state_topic["read"] = sorted(set(stream[:MAX_TOPIC_POSTS]))[-2000:]
    return title, cat, blue


def save_blue_post(base, forum, p, title, cat, events):
    path = OUT / "official" / f"{forum}-{p['id']}.json"
    rec = load_json(path, None)
    text = to_text(p.get("cooked"))
    if not text and p.get("raw"):
        text = p["raw"]
    h = hashlib.sha1(text.encode("utf-8")).hexdigest()
    updated = p.get("updated_at") or p.get("created_at")
    url = f"{base}/t/{p.get('topic_slug') or p.get('topic_id')}/{p.get('topic_id')}/{p.get('post_number', 1)}"
    if rec is None:
        rec = {"forum": forum, "post_id": p["id"], "topic_id": p.get("topic_id"), "post_number": p.get("post_number"),
               "topic_title": title, "category_id": cat, "author": p.get("username"),
               "author_title": p.get("user_title") or p.get("primary_group_name") or "",
               "created_utc": zstr(iso(p.get("created_at"))), "url": url, "versions": []}
        added = text.splitlines()
        kind, when = "new", rec["created_utc"]
    else:
        if rec["versions"] and rec["versions"][-1]["sha1"] == h:
            rec["checked_utc"] = NOW_S
            path.write_text(json.dumps(rec, ensure_ascii=False, indent=1), encoding="utf-8")
            return rec
        old = set(rec["versions"][-1]["text"].splitlines()) if rec["versions"] else set()
        added = [l for l in text.splitlines() if l not in old]
        kind, when = "edit", zstr(iso(updated)) or NOW_S
        rec["topic_title"] = title or rec["topic_title"]
    rec["versions"].append({"seen_utc": NOW_S, "updated_utc": zstr(iso(updated)), "sha1": h, "text": text})
    rec["checked_utc"] = NOW_S
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(rec, ensure_ascii=False, indent=1), encoding="utf-8")
    if added:
        events.append({"seen_utc": NOW_S, "forum": forum, "kind": kind, "event_utc": when, "post_id": p["id"],
                       "topic_id": p.get("topic_id"), "topic_title": rec["topic_title"], "author": rec["author"],
                       "added_lines": len(added), "url": url, "added": added})
    return rec


def recheck_known(base, forum, events, state):
    """Hotfix lists are edited in place: re-read recent blue posts for changes."""
    n = 0
    limit = NOW - timedelta(days=RECHECK_DAYS)
    for path in sorted((OUT / "official").glob(f"{forum}-*.json")):
        rec = load_json(path, None)
        if not rec or not rec.get("versions"):
            continue
        last_change = iso(rec["versions"][-1]["seen_utc"])
        if last_change and last_change < limit:
            continue
        try:
            p = get(f"{base}/posts/{rec['post_id']}.json")
        except urllib.error.HTTPError as e:
            print(f"  post {rec['post_id']}: HTTP {e.code}")
            continue
        p.setdefault("topic_id", rec["topic_id"])
        save_blue_post(base, forum, p, rec["topic_title"], rec.get("category_id"), events)
        n += 1
    return n


def write_topics(forum, state):
    rows = sorted(state.get("topics", {}).get(forum, {}).values(), key=lambda r: r[0])
    path = OUT / f"topics_{forum}.csv"
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(TOPIC_HEADER)
        w.writerows(rows)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    state_path = OUT / "state.json"
    state = load_json(state_path, {})
    info = {"run_utc": NOW_S, "result": "failed", "forums_ok": 0, "categories": 0, "topics_changed": 0,
            "blue_posts": 0, "new_events": 0, "requests": 0, "seconds": 0, "note": ""}
    events, notes = [], []
    try:
        for forum, base in FORUMS.items():
            fs = state.setdefault("forums", {}).setdefault(forum, {})
            first = iso(SINCE + "T00:00:00Z")
            cutoff = max(first, (iso(fs.get("last_ok")) or first) - timedelta(hours=6))
            print(f"[{forum}] since {zstr(cutoff)}")
            try:
                forever, cat_names, blue = discover(base)
                print(f"  Forever categories: {[(c, cat_names.get(c)) for c in sorted(forever)]}")
                print(f"  Blizzard groups: {list(blue.values())}")
                if not forever:
                    notes.append(f"{forum}: no Forever category found")
                changed, cand = scan_categories(base, forum, forever, set(blue), state, cutoff)
                print(f"  topics changed: {len(changed)}, with blue posters: {len(cand)}")
                cand |= group_posts(base, blue, forever, cutoff)
                cand |= search_topics(base, cutoff.strftime("%Y-%m-%d"))
                print(f"  topics to read for blue posts: {len(cand)}")
                append_gz_csv(OUT / "activity" / NOW.strftime("%Y") / NOW.strftime("%m") / (NOW.strftime("%d") + ".csv.gz"),
                              ACT_HEADER, changed)
                info["topics_changed"] += len(changed)
                info["categories"] += len(forever)
                tstate = fs.setdefault("topic_reads", {})
                blue_names = set(blue.values())
                for tid in sorted(cand):
                    try:
                        title, cat, posts = read_topic_blue_posts(base, tid, blue_names, tstate.setdefault(str(tid), {}))
                    except urllib.error.HTTPError as e:
                        print(f"  topic {tid}: HTTP {e.code}")
                        continue
                    if cat not in forever and not FOREVER_RE.search(title):
                        continue
                    if not posts and re.search(r"hotfix|patch notes|development notes", title, re.I):
                        print(f"  no blue post found in {tid} '{title[:50]}' (cat {cat})")
                    for p in posts:
                        save_blue_post(base, forum, p, title, cat, events)
                        info["blue_posts"] += 1
                info["blue_posts"] += recheck_known(base, forum, events, state)
                write_topics(forum, state)
                fs["last_ok"] = NOW_S
                info["forums_ok"] += 1
            except OutOfTime:
                notes.append(f"{forum}: time budget used, continues next run")
                write_topics(forum, state)
                break
            except Exception as e:
                notes.append(f"{forum}: {type(e).__name__}: {e}"[:160])
                print(f"  failed: {type(e).__name__}: {e}")
        events.sort(key=lambda e: (e["event_utc"], e["forum"], e["post_id"]))
        append_csv(OUT / "events.csv", EVENT_HEADER, [[e[k] for k in EVENT_HEADER] for e in events])
        if events:
            with open(OUT / "events.jsonl", "a", encoding="utf-8") as f:
                for e in events:
                    f.write(json.dumps(e, ensure_ascii=False) + "\n")
        info["new_events"] = len(events)
        for e in events[-60:]:  # short summary in the run log
            print(f"  {e['event_utc'][:16]} {e['forum']} {e['kind']:4} {e['added_lines']:4} lines  {e['author']}: {e['topic_title'][:70]}")
        info["result"] = "ok" if info["forums_ok"] == len(FORUMS) else ("partial" if info["forums_ok"] else "failed")
    finally:
        state["last_run"] = NOW_S
        state_path.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        info["requests"] = REQUESTS
        info["seconds"] = round(time.time() - STARTED)
        info["note"] = "; ".join(notes)[:300]
        append_csv(OUT / "runs.csv", RUN_HEADER, [[info[k] for k in RUN_HEADER]])
        print(json.dumps(info))
    if info["result"] == "failed":
        sys.exit(1)


if __name__ == "__main__":
    main()
