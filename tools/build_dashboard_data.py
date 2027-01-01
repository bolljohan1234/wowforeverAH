#!/usr/bin/env python3
"""Build the dashboard's data files from a clone of the wowforeverAH repo.
usage: build_dashboard_data.py <repo_clone> <out_dir>
Writes: snaps.json, history.json (one row per item, arrays aligned to snaps), names.json, runs.json and the other datasets below
Snapshots whose prices equal the previous one are skipped. Every item that was ever listed is kept;
old snapshots are thinned out, and thinned more when history.json passes the budget below."""
import csv, glob, gzip, hashlib, json, os, sys
from datetime import datetime, timezone

repo, out = sys.argv[1], sys.argv[2]
here = os.path.dirname(os.path.abspath(__file__))
BUDGET = 25_000_000         # bytes for history.json (about 5 MB compressed on the way to the browser)
H = 3600
names = json.load(open(os.path.join(repo, "items.json"), encoding="utf-8"))

def to_int(v):
    return int(v) if v not in ("", None) else None

# ---- read snapshots ----
snaps = []   # [(epoch_seconds, {item_id: row})]
last_hash = None
for f in sorted(glob.glob(os.path.join(repo, "data/*/*/*/*.csv.gz"))):
    raw = gzip.open(f, "rb").read()
    rows = list(csv.DictReader(raw.decode().splitlines()))
    core = hashlib.md5(json.dumps([[r["item_id"], r["min_price"], r["median_price"], r["total_qty"], r["num_listings"]]
                                    for r in rows if r["num_listings"] != "0"]).encode()).hexdigest()
    if core == last_hash:
        continue
    last_hash = core
    p = f.split(os.sep)
    stamp = "".join(p[-4:-1]) + p[-1][:4]
    t = int(datetime.strptime(stamp, "%Y%m%d%H%M").replace(tzinfo=timezone.utc).timestamp())
    snaps.append((t, {int(r["item_id"]): r for r in rows}))
snaps.sort(key=lambda s: s[0])

# ---- thin out old snapshots: all in last 48 h, 1 per 6 h up to 14 days, 1 per `far` days beyond ----
def thin(snaps, mid=14, far=1):
    if not snaps:
        return snaps
    newest = snaps[-1][0]
    keep, seen = [], set()
    for t, rows in snaps:
        age = newest - t
        if age <= 48 * H:
            keep.append((t, rows)); continue
        bucket = ("6h", t // (6 * H)) if age <= mid * 24 * H else ("d", t // (far * 24 * H))
        if bucket in seen:
            continue
        seen.add(bucket); keep.append((t, rows))
    return keep
# ---- price by hour of day, from ALL snapshots of the last 28 days (the thinned list above would favour the hours
# where the 6-hourly buckets start); per item and UTC hour: mean lowest buyout and number of snapshots ----
all_snaps = snaps

# ---- per-item columns for every item that was ever listed. Items are never dropped to save space (that once hid 4,800 of
# them from the site); when the file passes the budget, old snapshots are thinned more instead ----
def build(snaps, ids):
    out_rows = []
    for i in ids:
        cols = {k: [] for k in "mdqnox"}
        maxn = 0
        for _, rows in snaps:
            r = rows.get(i)
            if r is None:
                for k in cols: cols[k].append(None)
                continue
            listed = r["num_listings"] != "0"
            cols["m"].append(to_int(r["min_price"]) if listed else None)
            cols["d"].append(to_int(r["median_price"]) if listed else None)
            cols["q"].append(to_int(r["total_qty"]))
            cols["n"].append(to_int(r["num_listings"]))
            cols["o"].append(to_int(r.get("sold_est")))
            cols["x"].append(to_int(r.get("expired_est")))
            maxn = max(maxn, to_int(r["num_listings"]) or 0)
        if maxn > 0:
            out_rows.append({"id": i, **cols})
    return out_rows
for mid, far in ((14, 1), (7, 1), (7, 2), (7, 4), (7, 7), (7, 14)):
    snaps = thin(all_snaps, mid, far)
    hist = build(snaps, sorted({i for _, rows in snaps for i in rows if str(i) in names}))
    blob = json.dumps({"rows": hist}, separators=(",", ":"))
    if len(blob) <= BUDGET:
        break
T = [s[0] for s in snaps]
meta_note = f"Every item ever listed; old snapshots thinned (all <48 h, 6-hourly <{mid} d, then every {far} d)"
hist_doc = {"rows": hist, "meta": [
    {"label": "Source", "value": "Blizzard Game Data API, ruleset 1 (PvP), EU, Horde Auction House"},
    {"label": "Collector", "value": "collect.py in github.com/bolljohan1234/wowforeverAH (GitHub Actions)"},
    {"label": "Columns", "value": "m = lowest buyout, d = median, q = units for sale, n = listings, o = est. units sold, x = est. units expired; copper per item; arrays follow the snapshot list"},
    {"label": "Coverage", "value": meta_note},
]}
json.dump(hist_doc, open(os.path.join(out, "history.json"), "w"), separators=(",", ":"))
json.dump({"rows": [{"t": t * 1000} for t in T]}, open(os.path.join(out, "snaps.json"), "w"), separators=(",", ":"))
cut = all_snaps[-1][0] - 28 * 24 * H if all_snaps else 0
hsum, hcnt = {}, {}
for t, rows in all_snaps:
    if t < cut:
        continue
    h = (t // H) % 24
    for i, r in rows.items():
        mp = to_int(r.get("min_price"))
        if not mp or r.get("num_listings") in ("0", "", None) or str(i) not in names:
            continue
        hsum.setdefault(i, [0] * 24)[h] += mp
        hcnt.setdefault(i, [0] * 24)[h] += 1
hrows = []
for i in sorted(hsum):
    c = hcnt[i]
    if sum(1 for x in c if x) < 4:   # needs at least 4 different hours to say anything
        continue
    hrows.append({"id": i, "m": [round(hsum[i][h] / c[h]) if c[h] else None for h in range(24)], "c": c})
json.dump({"rows": hrows, "meta": {"days": 28, "snapshots": sum(1 for t, _ in all_snaps if t >= cut)}}, open(os.path.join(out, "hourly.json"), "w"), separators=(",", ":"))
print("hourly profiles:", len(hrows), "items from", sum(1 for t, _ in all_snaps if t >= cut), "snapshots")
# ---- day by day: when the lowest buyout was at its lowest and highest each day (Stockholm days), from ALL snapshots of the
# last 28 days; per item one row per day: [day, low, low minute, low ties, high, high minute, high ties, snapshots].
# Split into 64 files by item id (site/data/daily/<id % 64>.json) so the page only loads the one it needs ----
from zoneinfo import ZoneInfo
STO = ZoneInfo("Europe/Stockholm")
dayx = {}
for t, rows in all_snaps:
    if t < cut:
        continue
    lt = datetime.fromtimestamp(t, STO)
    day, minute = lt.strftime("%Y-%m-%d"), lt.hour * 60 + lt.minute
    for i, r in rows.items():
        mp = to_int(r.get("min_price"))
        if not mp or r.get("num_listings") in ("0", "", None) or i not in hsum:
            continue
        dayx.setdefault(i, {}).setdefault(day, []).append((minute, mp))
ddir = os.path.join(out, "daily")
os.makedirs(ddir, exist_ok=True)
shards = {}
from datetime import date as _date
def _med(v):
    v = sorted(v); n = len(v)
    return None if not n else (v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2)
# ---- normal price: per item the MEDIAN of one lowest buyout per hour over the last 7 days (every hour counts the same; the
# thinned history keeps every snapshot of the last 48 h but only one per 6 h before, which tilted the old average towards the
# last 2 days). Row: id, med (normal), c (hourly points), f / l (first / last point, epoch s), lo / hi (7-day low / high),
# sw (usual swing: median distance of the hourly prices from the normal, as a share of it). Needs 4+ points over 12+ h. ----
ncut = all_snaps[-1][0] - 7 * 24 * H if all_snaps else 0
per = {}
for t, rows in all_snaps:
    if t < ncut:
        continue
    for i, r in rows.items():
        mp = to_int(r.get("min_price"))
        if not mp or r.get("num_listings") in ("0", "", None) or str(i) not in names:
            continue
        per.setdefault(i, {})[t // H] = (t, mp)   # the last snapshot in each hour
nrows = []
for i, hrs in per.items():
    v = sorted(hrs.values())
    if len(v) < 4 or v[-1][0] - v[0][0] < 12 * H:
        continue
    ps = [p for _, p in v]
    med = _med(ps)
    sw = _med([abs(p - med) / med for p in ps]) if med else None
    nrows.append({"id": i, "med": round(med), "c": len(ps), "f": v[0][0], "l": v[-1][0], "lo": min(ps), "hi": max(ps), "sw": round(sw, 4) if sw is not None else None})
json.dump({"rows": nrows}, open(os.path.join(out, "norm.json"), "w"), separators=(",", ":"))
print("normal prices:", len(nrows), "items")
wk_devs = [[] for _ in range(7)]   # per weekday (Mon = 0): each item's average deviation, for the all-items view
for i, days in dayx.items():
    rows_ = []
    for day in sorted(days):
        pts = sorted(days[day])
        if len(pts) < 6:   # too few snapshots that day to say when it was cheapest
            continue
        lo, hi = min(p for _, p in pts), max(p for _, p in pts)
        lom = next(m for m, p in pts if p == lo); him = next(m for m, p in pts if p == hi)
        rows_.append([day, lo, lom, sum(1 for _, p in pts if p == lo) - 1, hi, him, sum(1 for _, p in pts if p == hi) - 1, len(pts), round(sum(p for _, p in pts) / len(pts))])
    # weekday effect: each day's mean against the median of the item's daily means within 3 days either side (removes the trend);
    # row[9] = that deviation, only when 4+ days are in the window
    ords = [_date.fromisoformat(r[0]).toordinal() for r in rows_]
    per_wd = [[] for _ in range(7)]
    for k, r in enumerate(rows_):
        win = [rows_[j][8] for j in range(len(rows_)) if abs(ords[j] - ords[k]) <= 3]
        dev = None
        ref = _med(win) if len(win) >= 4 else None
        if ref:
            dev = round(r[8] / ref - 1, 4)
            per_wd[_date.fromisoformat(r[0]).weekday()].append(dev)
        r.append(dev)
    if len(rows_) >= 7:
        for w in range(7):
            if per_wd[w]:
                wk_devs[w].append(sum(per_wd[w]) / len(per_wd[w]))
    if rows_:
        shards.setdefault(int(i) % 64, {})[str(i)] = rows_
for k in range(64):
    json.dump(shards.get(k, {}), open(os.path.join(ddir, f"{k}.json"), "w"), separators=(",", ":"))
wk_days = [0] * 7   # how many calendar days of each weekday the data covers
for d in sorted({day for days in dayx.values() for day in days}):
    wk_days[_date.fromisoformat(d).weekday()] += 1
json.dump({"rows": [{"wd": w, "dev": None if _med(wk_devs[w]) is None else round(_med(wk_devs[w]), 4), "items": len(wk_devs[w]), "days": wk_days[w]} for w in range(7)]},
          open(os.path.join(out, "weekday.json"), "w"), separators=(",", ":"))
print("weekday (all items):", [(r, len(wk_devs[r])) for r in range(7)])
print("daily extremes:", sum(len(v) for v in shards.values()), "items in 64 files,", sum(os.path.getsize(os.path.join(ddir, f)) for f in os.listdir(ddir)) // 1024, "KB")
kept = {r["id"] for r in hist}
vp = os.path.join(repo, "vendor.json")
vendor = json.load(open(vp)) if os.path.exists(vp) else {}
qp = os.path.join(repo, "quality.json")
quality = json.load(open(qp)) if os.path.exists(qp) else {}
ip = os.path.join(repo, "icons.json")
icondoc = json.load(open(ip)) if os.path.exists(ip) else {"items": {}, "data": {}}
icon_of = icondoc.get("items", {})
json.dump({"rows": [{"id": i, "name": names[str(i)], "vendor": vendor.get(str(i)), "icon": icon_of.get(str(i)), "q": quality.get(str(i))} for i in sorted(kept)]}, open(os.path.join(out, "names.json"), "w"), separators=(",", ":"), ensure_ascii=False)

# ---- runs ----
runs = []
rp = os.path.join(repo, "runs.csv")
if os.path.exists(rp):
    for r in csv.DictReader(open(rp, encoding="utf-8")):
        runs.append({"run": r["run_utc"], "result": r["result"], "snap": r["snapshot_utc"], "items": to_int(r["items"]),
                     "listings": to_int(r["listings"]), "house": r["house_id"], "seconds": to_int(r["seconds"]), "note": r["note"]})
else:
    for f in sorted(glob.glob(os.path.join(repo, "data/*/*/*/*.csv.gz"))):
        p = f.split(os.sep); stamp = "".join(p[-4:-1]) + p[-1][:4]
        iso = datetime.strptime(stamp, "%Y%m%d%H%M").strftime("%Y-%m-%dT%H:%M:00Z")
        runs.append({"run": iso, "result": "legacy", "snap": iso, "items": None, "listings": None, "house": "", "seconds": None,
                     "note": "run time taken from the snapshot file name"})
json.dump({"rows": runs, "meta": [{"label": "Source", "value": "runs.csv in the repository" if os.path.exists(rp) else "Snapshot file names (runs.csv does not exist yet)"}]},
          open(os.path.join(out, "runs.json"), "w"), separators=(",", ":"))

print(f"{len(T)} distinct snapshots, {len(hist)} items (6-hourly to {mid} d, then every {far} d), history {len(blob)/1e6:.2f} MB, {len(runs)} runs")

# profession data (optional): professions.json from the collector -> profs.json rows {id, uses, makes}
pp = os.path.join(repo, "professions.json")
prof_rows = []
if os.path.exists(pp):
    pd = json.load(open(pp, encoding="utf-8"))
    uses, makes = pd.get("uses", {}), pd.get("makes", {})
    for k in sorted(set(uses) | set(makes), key=int):
        prof_rows.append({"id": int(k), "uses": ", ".join(uses.get(k, [])), "makes": ", ".join(makes.get(k, []))})
json.dump({"rows": prof_rows}, open(os.path.join(out, "profs.json"), "w"), separators=(",", ":"), ensure_ascii=False)
print("profession rows:", len(prof_rows))

# icons: only icons of kept items
used = {icon_of.get(str(i)) for i in kept} - {None}
json.dump({"rows": [{"name": n, "data": d} for n, d in sorted(icondoc.get("data", {}).items()) if n in used]}, open(os.path.join(out, "icons.json"), "w"), separators=(",", ":"))
print("icon images:", len(used & set(icondoc.get("data", {}))))
# recipes (optional)
rec_rows = []
sk_path = os.path.join(repo, "skills.json") if "repo" in globals() else "skills.json"
skills = json.load(open(sk_path)).get("recipes", {}) if os.path.exists(sk_path) else {}
if os.path.exists(pp):
    cats = pd.get("cats", {})
    for rid, rec in pd.get("recipes", {}).items():
        if rec.get("o") is None or not rec.get("r") or "[DNT]" in rec.get("p", ""):
            continue
        t, c = cats.get(rid, ["", ""])
        rec_rows.append({"id": int(rid), "p": rec["p"], "tier": t, "cat": c, "name": rec.get("n") or "", "out": rec["o"], "q": rec.get("q") or 1, "r": json.dumps(rec["r"], separators=(",", ":")), "lvl": (skills.get(rid) or [None])[0]})
json.dump({"rows": rec_rows}, open(os.path.join(out, "recipes.json"), "w"), separators=(",", ":"), ensure_ascii=False)
print("recipes:", len(rec_rows))

# food buffs (Info > Food buffs): the user's list of cooking buffs (reference/food_buffs.csv), matched to Blizzard's cooking recipes by name
# (the made item's name first, then the recipe's name), and fishing spots keyed by Blizzard item id (reference/fishing.csv) -> food.json, fish.json
ref = os.path.join(repo, "reference")
food_rows, fish_rows = [], []
if os.path.exists(os.path.join(ref, "food_buffs.csv")) and os.path.exists(pp):
    cook = [(rid, rec) for rid, rec in pd.get("recipes", {}).items() if rec.get("p") == "Cooking" and rec.get("o") is not None]
    by_out = {names.get(str(rec["o"])): (rid, rec) for rid, rec in cook if names.get(str(rec["o"]))}
    by_rec = {rec.get("n"): (rid, rec) for rid, rec in cook if rec.get("n")}
    for k, row in enumerate(csv.DictReader(open(os.path.join(ref, "food_buffs.csv"), encoding="utf-8"))):
        hit = by_out.get(row["recipe"]) or by_rec.get(row["recipe"])
        rid, rec = hit if hit else (None, {})
        out_id = rec.get("o")
        food_rows.append({"k": k, "name": names.get(str(out_id)) or rec.get("n") or row["recipe"], "rid": int(rid) if rid else None, "id": out_id,
                          "cook": to_int(row["cooking"]), "stat": row["stat"], "val": float(row["value"]), "buff": row["buff"],
                          "r": json.dumps([[i, q, names.get(str(i))] for i, q in rec.get("r") or []], separators=(",", ":"), ensure_ascii=False)})
    miss = [r["name"] for r in food_rows if r["rid"] is None]
    print("food buffs:", len(food_rows), "not matched to a Blizzard recipe:", miss or "none")
if os.path.exists(os.path.join(ref, "fishing.csv")):
    for row in csv.DictReader(open(os.path.join(ref, "fishing.csv"), encoding="utf-8")):
        i = int(row["id"])
        fish_rows.append({"id": i, "name": names.get(str(i)) or "Item " + str(i), "water": row["water"], "where": row["where"],
                          "cast": to_int(row["cast"]), "nomiss": to_int(row["nomiss"]), "season": row["season"] or None, "time": row["time"] or None, "src": row["source"]})
# campsite stations (Info > Campsite stations): reference/camping.csv names Blizzard's recipe id for each station, with tier, skill, where its blueprint comes from and its effect
camp_rows = []
if os.path.exists(os.path.join(ref, "camping.csv")) and os.path.exists(pp):
    allrec = pd.get("recipes", {})
    for k, row in enumerate(csv.DictReader(open(os.path.join(ref, "camping.csv"), encoding="utf-8"))):
        rec = allrec.get(row["recipe"], {})
        out_id = rec.get("o")
        camp_rows.append({"k": k, "prof": row["profession"], "tier": to_int(row["tier"]), "skill": to_int(row["skill"]), "rid": int(row["recipe"]), "id": out_id,
                          "name": names.get(str(out_id)) or rec.get("n") or "Recipe " + row["recipe"], "from": row["from"], "where": row["where"], "effect": row["effect"],
                          "r": json.dumps([[i, q, names.get(str(i))] for i, q in rec.get("r") or []], separators=(",", ":"), ensure_ascii=False)})
    print("camp stations:", len(camp_rows), "not in Blizzard's recipes:", [r["rid"] for r in camp_rows if r["id"] is None] or "none")
json.dump({"rows": camp_rows}, open(os.path.join(out, "camp.json"), "w"), separators=(",", ":"), ensure_ascii=False)
json.dump({"rows": food_rows}, open(os.path.join(out, "food.json"), "w"), separators=(",", ":"), ensure_ascii=False)
json.dump({"rows": fish_rows}, open(os.path.join(out, "fish.json"), "w"), separators=(",", ":"), ensure_ascii=False)
print("fish:", len(fish_rows))

# price ladders (optional): cheapest price levels per item, only for kept items
import gzip
lad_rows = []
lp = os.path.join(repo, "ladder.json.gz")
if os.path.exists(lp):
    ld = json.load(gzip.open(lp, "rt", encoding="utf-8")).get("l", {})
    for iid, lv in ld.items():
        if int(iid) in kept or str(iid) in {str(k) for k in kept}:
            lad_rows.append({"id": int(iid), "l": json.dumps(lv, separators=(",", ":"))})
json.dump({"rows": lad_rows}, open(os.path.join(out, "ladder.json"), "w"), separators=(",", ":"))
print("ladders:", len(lad_rows))

# sale prices (optional): what vanished, not-about-to-expire auctions were listed at; last 7 days
import glob
sale_rows = []
from datetime import timedelta
cut = (datetime.now(timezone.utc) - timedelta(days=7)).strftime("%Y-%m-%dT%H:%MZ")
for fp in sorted(glob.glob(os.path.join(repo, "sales", "*", "*", "*.csv.gz"))):
    try:
        for ln in gzip.open(fp, "rt", encoding="utf-8").read().splitlines()[1:]:
            t, i, k, u, lo, av, hi = ln.split(",")
            if t >= cut:
                sale_rows.append({"k": k, "id": int(i), "t": t, "u": int(u), "lo": int(lo), "av": int(av), "hi": int(hi)})
    except Exception as e:
        print("sales file skipped", fp, e)
# the page only gets a summary per item: units and value sold and expired, the sold price range and the 8 newest sales
# (the full rows were ~110 MB of JSON, two thirds of everything the page downloaded)
summ = {}
for r in sale_rows:
    a = summ.setdefault(r["id"], {"id": r["id"], "su": 0, "sv": 0, "lo": None, "hi": None, "eu": 0, "ev": 0, "last": []})
    if r["k"] == "s":
        a["su"] += r["u"]
        a["sv"] += r["u"] * r["av"]
        a["lo"] = r["lo"] if a["lo"] is None else min(a["lo"], r["lo"])
        a["hi"] = r["hi"] if a["hi"] is None else max(a["hi"], r["hi"])
        a["last"].append([r["t"], r["u"], r["av"]])
    elif r["k"] == "e":
        a["eu"] += r["u"]
        a["ev"] += r["u"] * r["av"]
for a in summ.values():
    a["last"] = sorted(a["last"], key=lambda x: x[0], reverse=True)[:8]
json.dump({"rows": list(summ.values())}, open(os.path.join(out, "salesum.json"), "w"), separators=(",", ":"))
print("sale price rows:", len(sale_rows))

# ladder history (optional): per item, the cheapest and second cheapest price level at each saved ladder time, last 7 days
cut3 = (datetime.now(timezone.utc) - timedelta(days=3)).strftime("%Y-%m-%dT%H:%MZ")
lh = {}
times = []
for fp in sorted(glob.glob(os.path.join(repo, "ladderhist", "*", "*", "*.csv.gz"))):
    try:
        for ln in gzip.open(fp, "rt", encoding="utf-8").read().splitlines()[1:]:
            t, i, lv = ln.split(",")
            if t < cut3:
                continue
            if not times or times[-1] != t:
                times.append(t)
            lh.setdefault(int(i), {})[t] = lv
    except Exception as e:
        print("ladderhist file skipped", fp, e)
ms = [int(datetime.strptime(t, "%Y-%m-%dT%H:%MZ").replace(tzinfo=timezone.utc).timestamp() * 1000) for t in times]
lh_rows = []
for i, d in lh.items():
    if i not in kept and str(i) not in {str(k) for k in kept}:
        continue
    p1, q1, p2 = [], [], []
    for t in times:
        lv = d.get(t)
        if not lv:
            p1.append(None); q1.append(None); p2.append(None); continue
        lvls = [x.split("x") for x in lv.split(";")]
        p1.append(int(lvls[0][0])); q1.append(int(lvls[0][1])); p2.append(int(lvls[1][0]) if len(lvls) > 1 else None)
    lh_rows.append({"id": i, "t": ms, "p1": p1, "q1": q1, "p2": p2})
json.dump({"rows": lh_rows}, open(os.path.join(out, "ladderhist.json"), "w"), separators=(",", ":"))
print("ladder history items:", len(lh_rows), "times:", len(times))

# items in the newest snapshot that still have no name (the collector keeps trying), most listings first
import csv as _csv
_files = sorted(glob.glob(os.path.join(repo, "data/*/*/*/*.csv.gz")))
unnamed = []
if _files:
    for r in _csv.reader(gzip.open(_files[-1], "rt", encoding="utf-8")):
        if r and r[0].isdigit() and r[0] not in names:
            unnamed.append({"id": int(r[0]), "min": int(r[1] or 0), "n": int(r[4] or 0), "qty": int(r[3] or 0)})
unnamed.sort(key=lambda x: -x["n"])
json.dump({"rows": unnamed}, open(os.path.join(out, "unnamed.json"), "w"), separators=(",", ":"))
print("unnamed items:", len(unnamed))

# categories as the auction house shows them: [class, subclass, item level, required level, slot, binding, stack]
_cf = os.path.join(repo, "categories.json")
cats = []
if os.path.exists(_cf):
    for k, v in json.load(open(_cf, encoding="utf-8")).items():
        v = (v + [None] * 7)[:7]
        cats.append({"id": int(k), "cls": v[0], "sub": v[1] or "", "il": v[2], "rl": v[3], "slot": v[4], "bind": v[5], "stack": v[6]})
json.dump({"rows": cats}, open(os.path.join(out, "cats.json"), "w"), separators=(",", ":"))
print("categorised items:", len(cats))

# ---- gear variants (items sold in several versions that carry their own price, e.g. different suffixes) ----
vrows, vstamp = [], ""
vpath = os.path.join(repo, "variants.csv.gz")
if os.path.exists(vpath):
    with gzip.open(vpath, "rt", encoding="utf-8") as fh:
        first = fh.readline().strip()
        vstamp = first.lstrip("# ").strip() if first.startswith("#") else ""
        rd = csv.DictReader(fh if not first.startswith("#") else fh)
        for r in rd:
            try:
                vrows.append({"id": int(r["item_id"]), "b": r["bonus"], "lo": int(r["min_price"]), "md": int(r["median_price"]), "q": int(r["qty"]), "n": int(r["listings"])})
            except (KeyError, ValueError):
                continue
json.dump({"rows": vrows, "asof": vstamp}, open(os.path.join(out, "variants.json"), "w"), separators=(",", ":"))
print("variant rows:", len(vrows), "as of", vstamp)

# ---- BiS lists: the guide's choices (site/data/bis/<class>-<spec>/<phase>.json) joined with Blizzard's item data (name, quality, class, binding, icon) ----
# name: Blizzard first; the guide's (Wowhead) name only when Blizzard does not know the item yet, and only on the BiS tab
bis_rows = []
_bdir = os.path.join(repo, "site", "data", "bis")
_cats = json.load(open(_cf, encoding="utf-8")) if os.path.exists(_cf) else {}
# files: site/data/bis/<class>-<spec>/<phase>.json (a flat <class>-<spec>.json still works, as phase "pre-raid")
_bfiles = []
for _root, _dirs, _files in os.walk(_bdir) if os.path.isdir(_bdir) else []:
    for _f in _files:
        if _f.endswith(".json"):
            _rel = os.path.relpath(os.path.join(_root, _f), _bdir).replace(os.sep, "/")[:-5]
            _bfiles.append((_rel.split("/")[0], _rel.split("/")[1] if "/" in _rel else "pre-raid", os.path.join(_root, _f)))
for _key, _phase, _path in sorted(_bfiles):
    try:
        _doc = json.load(open(_path, encoding="utf-8"))
    except Exception as e:
        print("BiS file skipped:", _path, e)
        continue
    _order = {s["slot"]: (k, s.get("count", 1)) for k, s in enumerate(_doc.get("slots", []))}
    for _it in _doc.get("items", []):
        _i = str(_it["id"])
        _c = (_cats.get(_i, []) + [None] * 7)[:7]
        _ic = icon_of.get(_i)
        bis_rows.append({"spec": _key, "phase": _phase, "phase_name": _doc.get("phase") or _phase, "cls_name": _doc.get("class"), "spec_name": _doc.get("spec"), "guide": _doc.get("guide"),
                         "slot": _it["slot"], "so": _order.get(_it["slot"], (99, 1))[0], "count": _order.get(_it["slot"], (99, 1))[1],
                         "rank": _it["rank"], "tier": _it.get("tier"), "id": int(_i), "source": _it.get("source"), "side": _it.get("side"),
                         "detail": json.dumps(_it.get("detail", []), separators=(",", ":"), ensure_ascii=False),
                         "cost": json.dumps(_it.get("cost", []), separators=(",", ":"), ensure_ascii=False),
                         "needs": json.dumps(_it.get("needs", []), separators=(",", ":"), ensure_ascii=False),
                         "name": names.get(_i) or _it.get("name"), "q": quality.get(_i), "icls": _c[0], "isub": _c[1] or "", "bind": _c[5],
                         "icon": icondoc.get("data", {}).get(_ic) if _ic else None})
json.dump({"rows": bis_rows}, open(os.path.join(out, "bis.json"), "w"), separators=(",", ":"), ensure_ascii=False)
print("BiS rows:", len(bis_rows), "named:", sum(1 for r in bis_rows if r["name"]))
