#!/usr/bin/env python3
"""
What Blizzard's changes did to item prices (iteration 5, step 5.3).

Reads Blizzard's own posts saved by tools/collect_signals.py (signals/official/*.json), splits them into
single change lines (hotfix bullets), finds item names in each line and tags the change:

  kind       Drops / supply, Vendor price, Crafting, Uses, Item strength, Binding, Economy action, Fix, Change
  dir        +1 = should push the price up, -1 = down, 0 = unclear
             (more supply, e.g. a higher drop rate or a new vendor, pushes the price down;
              a stronger item pushes it up; a higher vendor sell price lifts the price floor)

Then measures each item's price around the change from the collected snapshots: the last snapshot
before the change, and 24 h, 3 days and 7 days after it, plus now; raw change and change against the
whole market (median change of all listed items over the same stretch), and units for sale.
verdict: As expected / Opposite / No clear effect / Too early / Before tracking (change older than the first snapshot).

Item names only come from Blizzard's API (items.json, categories.json); the posts are only signals.
Writes <out_dir>/news_impact.json. Standard library only.
Usage: python tools/news_impact.py <repo_dir> <out_dir>
"""
import csv
import gzip
import hashlib
import json
import re
import statistics
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

HORIZONS = [("h24", timedelta(hours=24)), ("h72", timedelta(hours=72)), ("d7", timedelta(days=7))]
NEAR = timedelta(hours=3)            # a horizon uses the snapshot closest to it within this distance
BEFORE_MAX = timedelta(hours=24)     # the "before" snapshot must be this close to the change
EFFECT = 0.05                        # moves smaller than 5% against the market count as no clear effect
SINCE = datetime(2026, 10, 28, tzinfo=timezone.utc)   # changes before launch week are beta notes
MIN_AFTER = timedelta(hours=6)       # "now" is only judged once the change is this old
RECIPE_PREFIX = re.compile(r"^(Recipe|Formula|Pattern|Plans|Schematic|Design|Manual|Technique): ")
SKIP_BINDING = {"Binds when picked up", "Quest Item", "Binds to Blizzard account", "Binds to account", "Binds to Warband"}

UP = r"increas|rais|higher|more |more$|improv|boost|bonus|now drop|can now drop|will now drop|added|now available|now sold|now also|greater|faster|extra"
DOWN = r"reduc|decreas|lower|less |less$|fewer|no longer|removed|nerf|slower|lowered|can't|cannot|reduced"
SUPPLY = r"drop|loot|sold by|available from|vendor[s]? (now )?sell|purchas|respawn|spawn rate|gather|yield|caught"
VENDOR_SELL = r"sell[s]? to vendors?|vendor (sell )?price|sell value|sell price|sells? for"
DEMAND = r"(able to be |can be |be )?used (in|for|to)|usable|can use"
BIND = r"bind on|bind-on|binds when|soulbound|unbound"
WAS = re.compile(r"(\d+(?:\.\d+)?)\D{0,30}\(was (\d+(?:\.\d+)?)")
SKIP_SECTIONS = re.compile(r"^(classes|talents|player versus player|pvp|user interface|quests?|achievements|creatures|enemies and npcs)\b", re.I)
CRAFT = r"reagent|requires?|recipe|craft|cost|materials?"
ECON = r"exploit|economy|heuristic|suspend|banned|removed from (the )?game|hold"
FIX = r"fixed (an issue|a bug)|now correctly|the correct|corrected|as intended|as expected"
MONEY = re.compile(r"(\d+)\s*(gold|silver|copper|g|s|c)\b", re.I)


def iso(s):
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc)
    except (AttributeError, ValueError):
        return None


def money(text):
    """Copper amount of the first money phrase, e.g. '1 copper' -> 1, '2 silver' -> 200."""
    tot, found = 0, False
    for n, u in MONEY.findall(text):
        found = True
        u = u.lower()[0]
        tot += int(n) * (10000 if u == "g" else 100 if u == "s" else 1)
        break
    return tot if found else None


def tag(line, context):
    """(kind, dir) for one change line; context = its parent bullets and section headers."""
    t = line.lower()
    up, down = bool(re.search(UP, t)), bool(re.search(DOWN, t))
    m = WAS.search(t)   # "5 bolts (was 4 bolts)": the numbers decide the direction
    if m:
        new, old = float(m.group(1)), float(m.group(2))
        up, down = new > old, new < old
    if re.search(VENDOR_SELL, t):
        new = money(t.split("(was")[0]) if "(was" in t else None
        old = money(t.split("(was", 1)[1]) if "(was" in t else None
        d = (1 if new > old else -1 if new < old else 0) if new is not None and old is not None else (1 if up and not down else -1 if down and not up else 0)
        return "Vendor price", d
    if re.search(ECON, t) and not re.search(FIX, t):
        return "Economy action", 0
    if re.search(BIND, t):
        return "Binding", 0
    if re.search(DEMAND, t) and (up or down):
        return "Uses", 1 if up and not down else -1 if down and not up else 0
    if re.search(SUPPLY, t):
        d = -1 if up and not down else 1 if down and not up else 0   # more supply -> lower price
        return "Drops / supply", d
    if re.search(FIX, t):
        return "Fix", 0
    if re.search(CRAFT, t):
        d = -1 if down and not up else 1 if up and not down else 0   # cheaper to make -> lower price
        return "Crafting", d
    if re.search(FIX, t):
        return "Fix", 0
    if up or down:
        return "Item strength", 1 if up and not down else -1 if down and not up else 0
    return "Change", 0


def load_items(repo):
    names = json.loads((repo / "items.json").read_text(encoding="utf-8"))
    cats = {}
    try:
        cats = json.loads((repo / "categories.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        pass
    by_name = {}
    for iid, nm in names.items():
        if not nm or not isinstance(nm, str):
            continue
        c = cats.get(iid) or []
        if len(c) > 5 and c[5] in SKIP_BINDING:
            continue
        by_name.setdefault(nm, []).append(int(iid))
    # recipes: "Formula: Enchant Bracer - Agility" can be named without the prefix in notes
    for nm in list(by_name):
        m = RECIPE_PREFIX.match(nm)
        if m:
            short = nm[m.end():]
            if short not in by_name and " " in short:
                by_name.setdefault(short, []).extend(by_name[nm])
    # names short enough to be ordinary words are skipped (case-sensitive match below)
    usable = [n for n in by_name if len(n) >= 6 or " " in n]
    usable.sort(key=len, reverse=True)
    pat = re.compile(r"(?<![\w'])(" + "|".join(re.escape(n) for n in usable) + r")(?![\w'])")
    return by_name, pat, names


MONTHS = "january february march april may june july august september october november december".split()


def header_date(s):
    """'November 25, 2026' or '25 November 2026' -> datetime (noon UTC), else None."""
    m = re.match(r"^\s*(?:(\d{1,2}) ([A-Za-z]+)|([A-Za-z]+) (\d{1,2}),?) (\d{4})\s*$", s)
    if not m:
        return None
    day, mon = (m.group(1), m.group(2)) if m.group(1) else (m.group(4), m.group(3))
    if mon.lower() not in MONTHS:
        return None
    return datetime(int(m.group(5)), MONTHS.index(mon.lower()) + 1, int(day), 12, tzinfo=timezone.utc)


def split_lines(text):
    """Yields (line, context, date) with context = section header and parent bullets above the line,
    date = the latest date header above it (hotfix lists group fixes under dates)."""
    stack = []      # (indent, text) of parent bullets
    header, date = "", None
    for raw in text.splitlines():
        m = re.match(r"^( *)- (.*)$", raw)
        if not m:
            d = header_date(raw)
            if d:
                date, header = d, ""
            else:
                header = raw.strip()
            stack = []
            yield raw.strip(), "", date
            continue
        ind, body = len(m.group(1)), m.group(2).strip()
        while stack and stack[-1][0] >= ind:
            stack.pop()
        ctx = " / ".join([header] + [s for _, s in stack])
        yield body, ctx, date
        stack.append((ind, body))


def official_changes(repo):
    """One entry per change line. Time: a post's creation time when the post was not edited much later
    (hotfix batches are posted as separate replies), the time an edit added the line, or else the date
    header above the line. EU/US duplicates merged; the earliest reliable time wins."""
    seen = {}
    for p in sorted((repo / "signals" / "official").glob("*.json")):
        try:
            rec = json.loads(p.read_text(encoding="utf-8"))
        except ValueError:
            continue
        created = iso(rec.get("created_utc"))
        prev = set()
        for k, v in enumerate(rec.get("versions") or []):
            upd = iso(v.get("updated_utc"))
            if k == 0:
                reliable = created if created and (upd is None or upd - created < timedelta(hours=2)) else None
            else:
                reliable = upd or iso(v.get("seen_utc"))
            lines = list(split_lines(v.get("text") or ""))
            for line, ctx, hdate in lines:
                if not line or line in prev:
                    continue
                when = reliable or hdate or created
                good = 2 if reliable else 1 if hdate else 0
                key = hashlib.sha1((line + "|" + ctx).encode("utf-8")).hexdigest()
                cur = seen.get(key)
                if cur is None or good > cur["good"] or (good == cur["good"] and when and cur["t"] and when < cur["t"]):
                    seen[key] = {"t": when, "good": good, "line": line, "ctx": ctx, "title": rec.get("topic_title") or "",
                                 "url": rec.get("url") or "", "author": rec.get("author") or ""}
            prev = set(l for l, _, _ in lines)
    return list(seen.values())


class Snaps:
    def __init__(self, repo):
        self.files = []
        for p in (repo / "data").glob("*/*/*/*.csv.gz"):
            try:
                t = datetime.strptime("".join(p.parts[-4:-1]) + p.name[:4], "%Y%m%d%H%M").replace(tzinfo=timezone.utc)
            except ValueError:
                continue
            self.files.append((t, p))
        self.files.sort()
        self.times = [t for t, _ in self.files]
        self.cache = {}

    def get(self, i):
        if i not in self.cache:
            rows = {}
            with gzip.open(self.files[i][1], "rt", encoding="utf-8") as f:
                for r in csv.DictReader(f):
                    try:
                        mp = int(r["min_price"]) if r["min_price"] else None
                    except ValueError:
                        mp = None
                    rows[int(r["item_id"])] = (mp, int(r["total_qty"] or 0), int(r["num_listings"] or 0))
            self.cache[i] = rows
        return self.cache[i]

    def before(self, t):
        idx = None
        for i, st in enumerate(self.times):
            if st <= t:
                idx = i
            else:
                break
        if idx is None or t - self.times[idx] > BEFORE_MAX:
            return None
        return idx

    def near(self, t):
        best = None
        for i, st in enumerate(self.times):
            d = abs(st - t)
            if d <= NEAR and (best is None or d < abs(self.times[best] - t)):
                best = i
        return best

    def market(self, a, b, cache={}):
        if (a, b) not in cache:
            A, B = self.get(a), self.get(b)
            ch = [B[i][0] / A[i][0] - 1 for i in A if A[i][0] and i in B and B[i][0] and A[i][2] >= 3 and B[i][2] >= 3]
            cache[(a, b)] = statistics.median(ch) if ch else 0.0
        return cache[(a, b)]


def main(repo, out_dir):
    repo, out_dir = Path(repo), Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    if (repo / "signals" / "official").exists():
        by_name, pat, names = load_items(repo)
        snaps = Snaps(repo)
        now_t = datetime.now(timezone.utc)
        last = len(snaps.files) - 1
        first_t = snaps.times[0] if snaps.times else None
        hits = {}
        for ch in official_changes(repo):
            if ch["t"] and ch["t"] < SINCE:
                continue   # beta notes from before launch week
            if SKIP_SECTIONS.search(ch["ctx"].split(" / ")[0]):
                continue
            found = set()
            for m in pat.finditer(ch["line"]):
                pre = re.search(r"([A-Z][\w’'-]*)\s+$", ch["line"][:m.start()])
                if pre and pre.group(1) not in ("The", "A", "An", "All", "Each", "Your", "Some", "Most", "Many", "Both"):
                    continue   # part of a longer name, e.g. "Spectral Iron Ore"
                if re.match(r"\s+[A-Z][a-z]", ch["line"][m.end():]):
                    continue   # e.g. "Shadowfang Keep"
                found.add(m.group(1))
            if not found:
                continue
            kind, d = tag(ch["line"], ch["ctx"])
            for nm in found:
                for iid in by_name[nm]:
                    key = (iid, ch["line"])
                    if key not in hits or (ch["t"] and hits[key]["t"] and ch["t"] < hits[key]["t"]):
                        hits[key] = dict(ch, id=iid, kind=kind, dir=d)
        for h in sorted(hits.values(), key=lambda x: (x["t"] or now_t), reverse=True):
            iid, t = h["id"], h["t"]
            r = {"id": iid, "name": names.get(str(iid), str(iid)), "t": int(t.timestamp() * 1000) if t else None,
                 "approx": h["good"] < 2, "kind": h["kind"], "dir": h["dir"], "line": h["line"][:400], "ctx": h["ctx"][:200], "title": h["title"],
                 "url": h["url"], "before": None, "before_qty": None, "now": None, "now_qty": None,
                 "chg": None, "mkt": None, "vs_mkt": None, "qty_chg": None, "h24": None, "h72": None, "d7": None,
                 "judged_on": None, "verdict": "Too early"}
            if last >= 0:
                L = snaps.get(last).get(iid)
                if L:
                    r["now"], r["now_qty"] = L[0], L[1]
            b = snaps.before(t) if t and last >= 0 else None
            if t is None or (first_t and t < first_t):
                r["verdict"] = "Before tracking"
            elif b is not None:
                B = snaps.get(b).get(iid)
                if B and B[0]:
                    r["before"], r["before_qty"] = B[0], B[1]
                    judged = None
                    for name, dt in HORIZONS:
                        i = snaps.near(t + dt)
                        if i is not None and i > b:
                            X = snaps.get(i).get(iid)
                            if X and X[0]:
                                raw = X[0] / B[0] - 1
                                r[name] = round(raw - snaps.market(b, i), 4)
                                judged = (name, i)
                    if judged is None and last > b and now_t - t >= MIN_AFTER:
                        judged = ("now", last)
                    if r["now"]:
                        r["chg"] = round(r["now"] / B[0] - 1, 4)
                        r["mkt"] = round(snaps.market(b, last), 4) if last > b else None
                        r["vs_mkt"] = round(r["chg"] - r["mkt"], 4) if r["mkt"] is not None else None
                        if B[1]:
                            r["qty_chg"] = round((r["now_qty"] or 0) / B[1] - 1, 4)
                    if judged:
                        name, i = judged
                        x = r[name] if name != "now" else r["vs_mkt"]
                        r["judged_on"] = name
                        if x is None:
                            r["verdict"] = "Too early"
                        elif r["dir"] == 0:
                            r["verdict"] = "Moved up" if x >= EFFECT else "Moved down" if x <= -EFFECT else "No clear effect"
                        elif abs(x) < EFFECT:
                            r["verdict"] = "No clear effect"
                        else:
                            r["verdict"] = "As expected" if (x > 0) == (r["dir"] > 0) else "Opposite"
                else:
                    r["verdict"] = "Not listed before"
            elif t and first_t and t >= first_t:
                r["verdict"] = "Gap in data"
            rows.append(r)
    out = {"built_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "rows": rows}
    (out_dir / "news_impact.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    from collections import Counter
    print(f"news_impact: {len(rows)} item changes;", dict(Counter(r["verdict"] for r in rows)))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ".", sys.argv[2] if len(sys.argv) > 2 else "site/data")
