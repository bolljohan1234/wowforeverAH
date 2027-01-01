// Every trade bug the website has had, as a test with made-up trades. Run: node --test tests/site/
// Found a new bug? Add a test that fails first, then fix it.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const { open, SITE } = require("./page.js");
const { NOW, H, DAY, ME, BANK, FUND, ITEMS, sets, char, world, fund, sell, buy, post, back, vendor, date } = require("./game.js");
const load = (db, over) => open({ db, sets: sets(over), now: NOW });
const sum = (rows, f) => rows.reduce((a, r) => a + f(r), 0);
const item = (p, calc, id) => p.rows(calc).find((r) => r.id === id);
const ids = [...fs.readFileSync(path.join(SITE, "calcs.js"), "utf8").matchAll(/dash\.calc\("([^"]+)"/g)].map((m) => m[1]);
const t0 = NOW - 5 * DAY;
function allParts(p) { for (const id of ids) p.rows(id); assert.deepEqual(p.errors, []); }   // rows() throws when a part failed to load

test("every part loads with a game file, and without one", async () => {
  allParts(await load(world({ legacy: { fund }, events: [buy(1001, 10, 900, t0), sell(1001, 5, 1200, t0 + H)], chars: { [ME]: char(), [FUND]: char() } })));
  allParts(await open({ sets: sets(), now: NOW }));
});

test("identical vendor sales in the same second all count (PR #77)", async () => {
  const p = await load(world({ events: [1, 2, 3].map(() => vendor(1001, 20, 50, t0)) }));
  assert.equal(sum(p.rows("ledger_saved"), (r) => r.qty), 60);
  assert.equal(p.rows("portfolio")[0].revenue, 3000);
  assert.equal(new Set(p.rows("ledger_saved").map((r) => r.id)).size, 3, "each trade has its own key");
});

test("identical purchases in the same second all count (PR #77)", async () => {
  const p = await load(world({ events: [buy(1003, 1, 20000, t0), buy(1003, 1, 20000, t0)] }));
  assert.equal(p.rows("portfolio")[0].paid, 40000);
});

test("two real identical sales both count (PR #77)", async () => {
  const p = await load(world({ events: [post(1003, 2, 20000, t0), sell(1003, 1, 20000, t0 + H), sell(1003, 1, 20000, t0 + H)] }));
  assert.equal(p.rows("portfolio")[0].revenue, 38000);
});

test("a sale mail saved again at every look in the mailbox counts once (PR #77)", async () => {
  const again = [0, 2, 4, 6, 8].map((s) => sell(1003, 1, 20000, t0 + H + s));
  const p = await load(world({ events: [post(1003, 1, 20000, t0), ...again] }));
  assert.equal(p.rows("portfolio")[0].revenue, 19000);
  assert.equal(item(p, "my_listings", 1003).sold, 1);
});

test("an expired mail emptied stack by stack counts once, with the mail's own quantity (PR #49)", async () => {
  const ev = [post(1001, 70, 1000, t0 - 2 * DAY, { deposit: 700 }), ...[70, 60, 40, 20].map((q, i) => back("expired", 1001, q, t0 + i)), { kind: "expired", char: ME, t: t0 + 5, name: "Test Ore (70)", qty: 1, total: 0 }];
  const p = await load(world({ events: ev }));
  const lost = p.rows("deposits_saved").filter((d) => d.kind === "lost");
  assert.equal(sum(lost, (d) => d.qty), 70);
  assert.equal(sum(lost, (d) => d.dep), 700);
  allParts(p);   // dropping repeats must not leave holes in the event list: that broke 13 parts (PR #50)
});

test("only lost deposits are a cost; a sold listing's deposit comes back (PR #46)", async () => {
  const p = await load(world({ events: [post(1001, 10, 1000, t0, { deposit: 100 }), sell(1001, 10, 1000, t0 + H, { deposit: 100 }), post(1002, 10, 5000, t0, { deposit: 200 }), back("expired", 1002, 10, t0 + 2 * DAY)] }));
  assert.equal(p.rows("portfolio")[0].realized, 9500 - 200);
});

test("amounts are exact when a price does not divide evenly (PR #47)", async () => {
  const p = await load(world({ events: [Object.assign(buy(1001, 3, 1, t0), { total: 1000 })] }));
  assert.ok(Math.abs(p.rows("portfolio")[0].paid - 1000) < 1e-6);
});

test("a sold auction leaves the auction house count (PR #76)", async () => {
  const at = NOW - 6 * H;
  const c = char({ auctionList: [{ id: 1002, qty: 10, unit: 5000, ends: NOW + DAY }], at: { auctions: at, mail: NOW, bags: NOW } });
  const p = await load(world({ chars: { [ME]: c }, events: [post(1002, 10, 5000, at - H), sell(1002, 4, 5000, at + 2 * H)] }));
  assert.equal(p.rows("holdings_saved")[0].items["1002"][3], 6);
});

test("an ended auction counts as mail until the mailbox is read, then it is gone (PR #76)", async () => {
  const at = NOW - 30 * H, one = (mail) => world({ chars: { [ME]: char({ auctionList: [{ id: 1002, qty: 10, unit: 5000, ends: NOW - 5 * H }], at: { auctions: at, mail, bags: NOW } }) }, events: [post(1002, 10, 5000, at - H)] });
  const before = (await load(one(at))).rows("holdings_saved")[0].items["1002"];
  assert.deepEqual([before[2], before[3]], [10, 0]);
  const after = (await load(one(NOW))).rows("holdings_saved")[0].items["1002"];
  assert.ok(!after || (after[2] === 0 && after[3] === 0));
});

test("sold with the gold on its way is not a loss (PR #77)", async () => {
  const p = await load(world({ chars: { [ME]: char({ at: { auctions: NOW - 60, mail: NOW - 120, bags: NOW } }) }, events: [buy(1002, 10, 4000, t0), post(1002, 10, 5000, NOW - H)] }));
  assert.equal(p.rows("holdings_saved")[0].items["1002"][2], 10);
  assert.equal(item(p, "ledger_pl", 1002).qty, 10);
});

test("posted items booked as used in the same second are not used up (PR #77)", async () => {
  const p = await load(world({ events: [post(1001, 20, 1000, t0), { kind: "used", char: ME, t: t0 + 1, id: 1001, qty: 20 }, { kind: "used", char: ME, t: t0 + H, id: 1004, qty: 5 }] }));
  assert.equal(item(p, "item_flows", 1001), undefined);
  assert.equal(item(p, "item_flows", 1004).used, 5);
});

test("gathered items are collected, not crafted (PR #78)", async () => {
  const p = await load(world({ events: [{ kind: "craft_made", char: ME, t: t0, id: 1004, qty: 3, craft: 1 }, { kind: "craft_use", char: ME, t: t0, id: 1001, qty: 2, craft: 2 }, { kind: "craft_made", char: ME, t: t0, id: 1002, qty: 1, craft: 2 }] }));
  assert.equal(item(p, "item_flows", 1004), undefined);
  assert.equal(item(p, "item_flows", 1002).made, 1);
});

test("value over time drops used-up materials and ignores one absurd listing (PR #77)", async () => {
  const S = sets(), h = S.history.find((r) => r.id === 1001); h.m = h.m.slice(); h.m[4] = 9999999;
  const p = await open({ db: world({ events: [buy(1001, 10, 1000, NOW - 9 * DAY), { kind: "used", char: ME, t: NOW - 5 * DAY, id: 1001, qty: 10 }, buy(1002, 1, 5000, NOW - 9 * DAY)], chars: { [ME]: char({ items: { bags: { 1002: 1 } } }) } }), sets: S, now: NOW });
  const ore = p.rows("pf_items").filter((r) => r.id === 1001);
  assert.ok(ore.length && ore.every((r) => r.t < (NOW - 4.5 * DAY) * 1000), "nothing left after it was used up");
  const S2 = sets(), b = S2.history.find((r) => r.id === 1002); b.m = b.m.slice(); b.m[4] = 9999999;
  const q = await open({ db: world({ events: [buy(1002, 1, 5000, NOW - 9 * DAY)], chars: { [ME]: char({ items: { bags: { 1002: 1 } } }) } }), sets: S2, now: NOW });
  assert.equal(Math.max(...q.rows("pf_items").map((r) => r.value)), 5000);
});

test("trades added by hand count everywhere (PR #74)", async () => {
  const p = await load(world({ chars: { [FUND]: char({ money: 100000 + 950 }) }, legacy: { fund, events: [sell(1001, 1, 1000, t0, { char: FUND })] } }));
  assert.equal(p.rows("ledger_fund")[0].src, "hand");
  assert.equal(item(p, "fund_cash", "sold").v, 950);
  assert.equal(item(p, "fund_cash", "other"), undefined);
});

test("the fund never counts in your own numbers", async () => {
  const p = await load(world({ chars: { [ME]: char({ money: 500 }), [FUND]: char({ money: 7000, items: { bags: { 1001: 5 } } }) }, legacy: { fund }, moneyLog: { [date(NOW)]: { [ME]: 500, [FUND]: 7000 } }, events: [buy(1001, 5, 1000, t0, { char: FUND })] }));
  assert.equal(p.rows("ledger_saved").length, 0);
  assert.equal(p.rows("gold_saved").at(-1).amount, 500);
  assert.equal(p.rows("portfolio")[0].paid, 0);
  assert.equal(p.rows("fund_pos")[0].id, 1001);
});

test("a cooldown from before the PC's restart is not 49 days long (PR #48)", async () => {
  const ready = NOW + H, p = await load(world({ chars: { [ME]: char({ cd: { s1: { name: "Test Cloth", ready: Math.round(ready + 4294967.296), dur: 4 * DAY, at: NOW } } }) } }));
  assert.ok(Math.abs(p.rows("cooldowns_saved")[0].ready / 1000 - ready) < 2);
});

test("only cooldowns a character can make are shown (addon v0.5.16)", async () => {
  const cd = (name, o) => Object.assign({ name, ready: NOW + H, at: NOW }, o);
  const recipes = [{ id: 1, name: "Transmute: Test Bar", out: 1002 }, { id: 2, name: "Transmute: Test Ore", out: 1001 }];
  const cds = { s1: cd("Test Cloth"), i1: cd("Test Shaker"), r1: cd("Transmute: Test Bar"), r2: cd("Transmute: Test Ore"), r3: cd("Transmute: Test Herb", { learned: true }), r4: cd("Transmute: Iron to Gold", { learned: true }), r5: cd("Transmute: Mithril to Truesilver") };
  const p = await open({ db: world({ chars: { [ME]: char({ cd: cds }), [BANK]: char({ cd: { r1: cds.r1 } }) }, events: [{ kind: "craft_made", char: ME, t: t0, id: 1002, qty: 1, craft: 1 }] }), sets: sets({ recipes }), now: NOW });
  assert.deepEqual(p.rows("cooldowns_saved").map((r) => r.name).sort(), ["Test Cloth", "Test Shaker", "Transmute: Test Bar", "Transmute: Test Herb"]);
});

test("a sale mail whose item the addon could not tell still counts", async () => {
  const p = await load(world({ events: [post(1003, 1, 20000, t0), Object.assign(sell(1003, 1, 20000, t0 + H), { id: null, name: "Test Boots of the Test" }), post(9999, 1, 700, t0), { kind: "sell", char: ME, t: t0 + H, name: "Nameless Eye", qty: 1, total: 700, cut: 35, deposit: 0, net: 665 }] }));
  assert.equal(p.rows("portfolio")[0].revenue, 19000 + 665);
  assert.equal(p.rows("listing_check").length, 0);
});

// ---------- the gold check itself ----------
const check = (p, id) => p.rows("gold_check").find((r) => r.id === id);
// a fund that bought 50 for 50,000, posted them (deposit 500) and sold 20 of them
function fundWorld(change = {}) {
  const f = { char: FUND };
  const gold = 100000 - 50000 - 500 + 20 * 2000 * 0.95 + 200;
  return world({ chars: { [FUND]: char(Object.assign({ money: gold, items: { bags: { 1001: 30 } } }, change.char)) }, legacy: { fund },
    events: [buy(1001, 50, 1000, t0, f), post(1001, 50, 2000, t0 + H, Object.assign({ deposit: 500 }, f)), sell(1001, 20, 2000, t0 + 2 * H, Object.assign({ deposit: 200 }, f)), back("expired", 1001, 30, t0 + 2 * DAY + H, f)].concat(change.events || []) });
}
test("gold check: the fund matches to the copper", async () => {
  const p = await load(fundWorld());
  assert.equal(check(p, "fund").diff, 0); assert.equal(check(p, "fund").warn, false); assert.equal(check(p, "lists").warn, false);
});
test("gold check: a trade counted twice and a missing trade both warn", async () => {
  const twice = await load(fundWorld({ events: [sell(1001, 20, 2000, t0 + 2 * H + 60, { char: FUND, deposit: 200 })] }));
  assert.equal(check(twice, "fund").warn, true); assert.equal(check(twice, "fund").diff, -38200);
  assert.deepEqual(twice.rows("listing_check").map((r) => [r.diff, r.why]), [[20, "Maybe counted twice"]]);
  const db = fundWorld(); db.events = db.events.filter((e) => e.kind !== "sell");
  const missing = await load(db);
  assert.equal(check(missing, "fund").diff, 38200); assert.equal(check(missing, "fund").warn, true);
  assert.deepEqual(missing.rows("listing_check").map((r) => [r.diff, r.why]), [[-20, "Sale or return not recorded"]]);
});
test("gold check: sale gold still in the mailbox is not a difference", async () => {
  const gold = 100000 - 50000 - 500 + 20 * 2000 * 0.95 + 200;
  assert.equal(check(await load(fundWorld({ char: { money: gold - 38200, mailMoney: 38200 } })), "fund").diff, 0);
});
test("gold check: gold mailed between your own characters cancels out, trades are explained", async () => {
  const d1 = date(NOW - 2 * DAY), d2 = date(NOW - DAY);
  const p = await load(world({ moneyLog: { [d1]: { [ME]: 50000, [BANK]: 0 }, [d2]: { [ME]: 11000, [BANK]: 40000 } }, events: [vendor(1001, 20, 50, NOW - DAY)] }));
  const r = p.rows("gold_days").at(-1);
  assert.deepEqual([r.change, r.trades, r.other], [1000, 1000, 0]);
});
test("gold check: a big unexplained day warns, and old ones stop warning", async () => {
  const day = (n) => world({ moneyLog: { [date(NOW - (n + 1) * DAY)]: { [ME]: 0 }, [date(NOW - n * DAY)]: { [ME]: 600000 } } });
  assert.equal(check(await load(day(2)), "own").warn, true);
  assert.equal(check(await load(day(20)), "own").warn, false);
});
test("gold check: auctions that are still running or just ended do not warn", async () => {
  const c = char({ auctionList: [{ id: 1001, qty: 5, unit: 1000, ends: NOW + DAY }], at: { auctions: NOW, mail: NOW, bags: NOW } });
  const p = await load(world({ chars: { [ME]: c }, events: [post(1001, 5, 1000, NOW - 2 * H), post(1002, 5, 5000, NOW - 2 * H)] }));
  assert.equal(p.rows("listing_check").length, 0);
});
test("gold check: every trade in the file is on the page", async () => {
  const p = await load(world({ events: [vendor(1001, 20, 50, t0), vendor(1001, 20, 50, t0), buy(1002, 3, 5000, t0), sell(1002, 3, 6000, t0 + H)] }));
  const r = check(p, "page"); assert.deepEqual([r.want, r.have, r.value, r.warn], [4, 4, 0, false]);
});
