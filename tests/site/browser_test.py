#!/usr/bin/env python3
"""Opens the real page in Chrome with made-up prices and a made-up game file, goes through every tab and fails on anything
that did not load, any script error, and the page bugs seen so far (search, totals rows, rarely listed items).
usage: python tests/site/browser_test.py     (needs: pip install playwright, Google Chrome, node)"""
import csv, functools, gzip, http.server, io, json, os, shutil, subprocess, sys, tempfile, threading
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
tmp = tempfile.mkdtemp()
fails = []
def check(ok, what):
    print(("ok    " if ok else "FAIL  ") + what)
    if not ok: fails.append(what)

# ---- a tiny repository with made-up prices, built with the real build script ----
repo, site = os.path.join(tmp, "repo"), os.path.join(tmp, "site")
ITEMS = {1001: ("Test Ore", 1000, 20), 1002: ("Test Bar", 5000, 20), 1003: ("Test Boots", 20000, 15), 1004: ("Formula: Enchant Weapon - Testing", 90000, 1)}
ITEMS.update({2000 + i: (f"Filler {i:03d}", 100 + i, 12) for i in range(600)})
now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
os.makedirs(repo)
def dump(name, obj): json.dump(obj, open(os.path.join(repo, name), "w"))
dump("items.json", {str(i): v[0] for i, v in ITEMS.items()})
dump("vendor.json", {str(i): 50 for i in ITEMS})
dump("quality.json", {str(i): 1 for i in ITEMS})
dump("categories.json", {str(i): ["Trade Goods", "Test", 1, 0, "", "", 0] for i in ITEMS})
shutil.copytree(os.path.join(ROOT, "reference"), os.path.join(repo, "reference"))
for k, h in enumerate((240, 120, 72, 48, 30, 24, 12, 6, 3, 2, 1)):
    t = now - timedelta(hours=h)
    d = os.path.join(repo, "data", t.strftime("%Y/%m/%d")); os.makedirs(d, exist_ok=True)
    buf = io.StringIO(); w = csv.writer(buf)
    w.writerow("item_id,min_price,median_price,total_qty,num_listings,sold_est,expired_est".split(","))
    for i, (_, price, n) in ITEMS.items():
        if i == 1004 and k != 2: continue                       # listed once, by one seller
        w.writerow([i, price + k, price + k, n, n, 2, 1])
    with gzip.open(os.path.join(d, t.strftime("%H%M") + ".csv.gz"), "wt") as f: f.write(buf.getvalue())
shutil.copytree(os.path.join(ROOT, "site"), site, ignore=lambda d, names: [n for n in names if os.path.basename(d) == "data"])
os.makedirs(os.path.join(site, "data"), exist_ok=True)
b = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "build_dashboard_data.py"), repo, os.path.join(site, "data")], capture_output=True, text=True)
check(b.returncode == 0, "the build script runs" + ("" if b.returncode == 0 else "\n" + b.stderr[-2000:]))
json.dump({"rows": []}, open(os.path.join(site, "data", "news_impact.json"), "w"))
built = {r["id"] for r in json.load(open(os.path.join(site, "data", "history.json")))["rows"]}
check(built == set(ITEMS), "an item listed only once stays on the site (PR #72)")

# ---- the made-up game file ----
game = os.path.join(tmp, "WoWForeverCompanion.lua")
subprocess.run(["node", "-e", """
const g = require(process.argv[1] + "/game.js"), { lua } = require(process.argv[1] + "/page.js"), now = Math.floor(Date.now() / 1000), t = now - 3 * 86400;
const at = { money: now, bags: now, mail: now, auctions: now }, c = (o) => g.char(Object.assign({ at }, o)), f = { char: g.FUND };
const db = g.world({ legacy: { fund: g.fund, goal: { target: 10000000, by: "2030-01-01" } },
  chars: { [g.ME]: c({ money: 123456, profs: { Alchemy: 300 }, items: { bags: { 1001: 5, 1003: 1 } } }), [g.BANK]: c({ money: 5000 }), [g.FUND]: c({ class: 11, money: 92000, items: { bags: { 1002: 1 } } }) },
  moneyLog: { [g.date(t)]: { [g.ME]: 100000, [g.BANK]: 5000, [g.FUND]: 100000 }, [g.date(now)]: { [g.ME]: 123456, [g.BANK]: 5000, [g.FUND]: 95000 } },
  events: [g.buy(1001, 20, 900, t), g.post(1001, 15, 1200, t, { deposit: 50 }), g.sell(1001, 15, 1200, t + 3600, { deposit: 50 }), g.buy(1002, 1, 5000, t, f), g.post(1003, 2, 20000, t), g.sell(1003, 1, 20000, t + 7200)]
    .concat(...Array.from({ length: 600 }, (_, i) => [g.post(2000 + i, 1, 100, t), Object.assign(g.sell(1001, 1, 100, t + 3600 + i), { id: 2000 + i, name: "Filler " + String(i).padStart(3, "0") })])) });
require("fs").writeFileSync(process.argv[2], "WoWForeverCompanionDB = " + lua(db));
""", os.path.join(ROOT, "tests", "site"), game], check=True)

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=site))
threading.Thread(target=srv.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{srv.server_port}/"
TABS = ["portfolio", "explorer", "bis", "food", "camp", "opps", "market", "margins", "fund", "info"]
BROKEN = """() => [...document.querySelectorAll('[data-draw]')].filter((e) => /failed to load/i.test(e.textContent) && !e.querySelector('[data-draw]')).map((e) => e.dataset.draw)"""

def visit(page, label):
    for t in TABS:
        b = page.locator(f'[data-tab="{t}"]')
        if b.count() == 0:
            b = page.locator(f'[data-up="{t}"]'); page.click(f'[data-tab="{b.evaluate("(e) => e.closest(`[data-grp]`).dataset.grp")}"]')
        b.click(); page.wait_for_timeout(150)
        check(page.is_visible(f'[data-panel="{t}"]'), f"{label}: {t} opens")
        bad = page.evaluate(BROKEN)
        check(not bad, f"{label}: {t}" + (f" failed: {', '.join(bad)}" if bad else ""))

with sync_playwright() as p:
    br = p.chromium.launch(executable_path=os.environ.get("CHROME") or shutil.which("google-chrome") or shutil.which("chromium"), args=["--no-sandbox"])
    page = br.new_page(viewport={"width": 1400, "height": 900})
    errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url); page.wait_for_function("() => dash.data('ledger_pl').status === 'ok'")
    visit(page, "without a game file")
    page.set_input_files("input[type=file]", game)
    page.wait_for_function("() => dash.data('gamedb').data.length === 1")
    visit(page, "with a game file")

    page.click('[data-tab="portfolio"]')
    # search: all typed words, in any order, ignoring capitals and punctuation (PR #72)
    page.fill("#g-search", "testing WEAPON formula"); page.wait_for_timeout(300)
    check("Enchant Weapon - Testing" in page.inner_text("#g-search-list"), "search finds an item by words in any order (PR #72)")
    page.fill("#g-search", "")
    # totals rows count every row, also those not drawn (PR #77): 602 items posted, 617 units, 500 rows drawn
    n, total = page.evaluate("() => { const b = document.querySelector('[data-draw=mylist_rows]'); return [b.children.length, b.lastChild.children[1].textContent]; }")
    check(n == 501 and total == "617", f"totals rows count more than the 500 rows drawn (PR #77): {n} rows, total {total}")
    # the gold check: one sale of 2 Test Boots is missing, and the fund lost 50s it can't explain
    strip = page.inner_text("[data-draw=status_strip]")
    check("Gold check: 2 to look at" in strip, "the header warns when the gold check fails: " + strip.replace("\n", " · "))
    page.click("[data-draw=status_strip] button"); page.wait_for_timeout(300)
    rows = page.inner_text("[data-draw=gcheck_rows]")
    check(page.is_visible("#h-gcheck") and "Test Fund" in rows and "Look" in rows, "the warning opens Info > Inputs > Gold check")
    if os.environ.get("SHOT"): page.screenshot(path=os.environ["SHOT"])
    page.goto(url + "fund.html"); page.wait_for_timeout(500)   # the fund report
    check(not errors, "no script errors" + ("" if not errors else ":\n" + "\n".join(errors[:10])))
    br.close()
srv.shutdown(); shutil.rmtree(tmp, ignore_errors=True)
print(f"{len(fails)} failed"); sys.exit(1 if fails else 0)
