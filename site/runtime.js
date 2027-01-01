// AH Tracker runtime for the hosted page (GitHub Pages).
// It gives the page code the same small "dash" surface the Claude artifact had:
//   dash.data(id) -> {status: "loading"|"ok"|"error", data, error}
//   dash.calc(id, {inputs, fn})   a value worked out from other datasets, kept until the data changes
//   dash.draw(name, fn)           fn(el) for every element with data-draw="name"; dash.draw(name) draws again
//   dash.onData(fn)               called whenever any data changes, before everything is drawn again
//   dash.setLink(tab)             remembers the open tab in the address
// Public auction house data comes from data/*.json next to this page (rebuilt by GitHub Actions after every collector run).
// Your own data (holdings, gold, trades, professions, goal) is read straight from WoWForeverCompanion.lua on your PC and never leaves it.
(function () {
  const PUBLIC = ["history", "snaps", "names", "runs", "ladder", "ladderhist", "salesum", "unnamed", "variants", "cats", "icons", "profs", "recipes", "news_impact", "hourly", "food", "fish", "camp", "weekday", "norm", "bis"];
  const DS = new Map();      // dataset id -> {status, data, error}
  const CALC = new Map();    // calc id -> {inputs, fn}
  const CC = new Map();      // calc id -> cached result
  const DRAW = new Map();    // draw name -> fn
  const LISTEN = [];
  let pending = false;

  const set = (id, v) => { DS.set(id, v); };
  function changed() {
    CC.clear();
    LISTEN.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; drawAll(); });
  }
  function data(id) {
    if (DS.has(id)) return DS.get(id);
    const c = CALC.get(id);
    if (!c) return { status: "error", data: null, error: new Error("Unknown data: " + id) };
    if (CC.has(id)) return CC.get(id);
    let out;
    const ins = c.inputs.map(data);
    const bad = ins.find((d) => d.status === "error");
    if (bad) out = { status: "error", data: null, error: bad.error };
    else if (ins.some((d) => d.status !== "ok")) out = { status: "loading", data: null };
    else {
      try { out = { status: "ok", data: c.fn(...ins.map((d) => d.data)) }; }
      catch (e) { console.error("calc " + id, e); out = { status: "error", data: null, error: e }; }
    }
    CC.set(id, out);
    return out;
  }
  function drawOne(name) {
    const fn = DRAW.get(name);
    if (!fn) return;
    document.querySelectorAll('[data-draw="' + name + '"]').forEach((el) => { try { fn(el); } catch (e) { console.error("draw " + name, e); } });
  }
  function drawAll() { for (const name of DRAW.keys()) drawOne(name); }

  window.dash = {
    data: data,
    calc: (id, spec) => { CALC.set(id, spec); },
    draw: (name, fn) => { if (fn) { DRAW.set(name, fn); drawOne(name); } else drawOne(name); },
    onData: (fn) => { LISTEN.push(fn); },
    updatingTo: () => (loading && newerAt ? newerAt : 0),   // the newer snapshot being loaded right now, or 0
    setLink: (tab) => { try { history.replaceState(null, "", "#" + tab); } catch (e) { /* ignore */ } },
  };

  // ---------- public data ----------
  PUBLIC.forEach((id) => set(id, { status: "loading", data: null }));
  set("notes", { status: "ok", data: [] });
  // Loaded at start, then again whenever the site has been rebuilt with newer prices (checked every 5 minutes
  // and when the tab is shown again), so a page left open never keeps old prices.
  const lastSnap = (rows) => (rows && rows.length ? rows[rows.length - 1].t : 0);
  // loading = when the current load started (0 = none); a load that has not finished in 4 minutes is given up,
  // so one stuck download can never stop the page from picking up newer prices again
  let loading = 0, newerAt = 0;
  const LOAD_LIMIT = 4 * 60000;
  function loadPublic(bust, keepOld) {
    const started = Date.now();
    loading = started;
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = keepOld ? setTimeout(() => { if (ctl) ctl.abort(); }, LOAD_LIMIT) : 0;   // only refreshes are given up; the page keeps its old prices
    const done = () => { clearTimeout(timer); if (loading === started) { loading = 0; newerAt = 0; } changed(); };
    return Promise.all(PUBLIC.map((id) => fetch("data/" + id + ".json" + bust, { cache: "no-store", signal: ctl ? ctl.signal : undefined }).then((r) => { if (!r.ok) throw new Error(id + ".json: HTTP " + r.status); return r.json(); })
      .then((j) => ({ id: id, ok: true, rows: Array.isArray(j) ? j : j.rows || [] }), (e) => ({ id: id, ok: false, error: e }))))
      .then((all) => {
        if (loading !== started) return;   // a newer load took over
        all.forEach((r) => { if (r.ok) set(r.id, { status: "ok", data: r.rows }); else if (!keepOld || !DS.get(r.id) || DS.get(r.id).status !== "ok") set(r.id, { status: "error", data: null, error: r.error }); });
      })
      .catch((e) => console.error("loading prices", e))
      .then(done);
  }
  function checkNewer() {
    if (document.hidden) return;
    if (loading) return;
    const cur = DS.get("snaps");
    if (!cur || cur.status !== "ok") return;
    fetch("data/snaps.json?v=" + Date.now(), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!j) return;
      const rows = Array.isArray(j) ? j : j.rows || [];
      if (lastSnap(rows) > lastSnap(cur.data)) { newerAt = lastSnap(rows); loadPublic("?v=" + Date.now(), true); changed(); }
    }).catch(() => {});
  }
  loadPublic("?v=" + Math.floor(Date.now() / 600000), false);   // first load: a copy at most 10 minutes old
  setInterval(checkNewer, 5 * 60000);
  setInterval(() => { if (!document.hidden) window.dash.draw("status_strip"); }, 60000);   // keeps "(x min ago)" current
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkNewer(); });
  window.addEventListener("focus", checkNewer);

  // ---------- your game file ----------
  set("gamefile", { status: "ok", data: [] });   // as read from the file; every table reads "gamedb" below
  const hm = (sec) => { const d = new Date(sec * 1000); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
  const day = (sec) => { const d = new Date(sec * 1000); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const E = (m) => window.LUA.entries(m);
  // What is really on the auction house now (user 2027-01-01). The game only shows your own auctions while the auction house is
  // open, so the saved list is as old as that character's last visit, while the mailbox keeps telling what sold or came back.
  //   - ended, and the mailbox was read after that: gone (sold, or already counted in the mailbox or bags)
  //   - ended, mailbox not read since: in the mailbox (the item, or its gold)
  //   - still running: minus what the sale mails since then sold at that price
  //   - posted, but neither listed, sold by mail nor returned: sold with the gold still on its way (up to an hour), so it counts as
  //     mail until the mailbox has been read more than an hour after the list
  const MAIL_LAG = 60, SALE_LAG = 3660, POST_WINDOW = 2 * 86400;   // s; expired items are in the mailbox within seconds, auctions run 48 h at most
  function auctionsNow(db, names, now) {
    const evs = E(db.events).map(([, e]) => e).filter((e) => e && (e.kind === "post" || e.kind === "sell" || e.kind === "expired" || e.kind === "cancelled"));
    let byName = null;
    const idOf = (e) => {
      if (e.id != null) return Number(e.id);
      if (!byName) byName = new Map(names.map((r) => [String(r.name).toLowerCase(), Number(r.id)]));
      return byName.get(String(e.name || "").toLowerCase());
    };
    const num = (v) => Number(v) || 0, chars = {};
    for (const [name, c] of E(db.chars)) {
      const list = E(c && c.auctionList).map(([, a]) => Object.assign({}, a, { qty: num(a.qty) || 1 })), at = num(c && c.at && c.at.auctions);
      chars[name] = c;
      if (!at) continue;
      const mailAt = num(c.at.mail), mine = evs.filter((e) => e.char === name && num(e.t) > at - POST_WINDOW);
      if (!list.length && !mine.length) continue;
      const way = new Map();   // item id -> units sold with the gold still on its way
      if (mailAt < at + SALE_LAG) {
        const open = new Map(), back = new Map(), late = new Map();   // "id|price" -> units not accounted for; id -> units returned before / after the list was read
        const add = (m, k, q) => m.set(k, (m.get(k) || 0) + q);
        for (const e of mine) if (e.kind === "post" && num(e.qty) && num(e.unit)) add(open, Number(e.id) + "|" + num(e.unit), num(e.qty));
        for (const e of mine) {
          const id = idOf(e), q = num(e.qty);
          if (e.kind === "sell" && q) { const k = id + "|" + Math.round(num(e.total) / q); if (open.has(k)) add(open, k, -q); }
          else if (e.kind === "expired" || e.kind === "cancelled") add(num(e.t) <= at ? back : late, id, q || 1);
        }
        for (const a of list) { const k = Number(a.id) + "|" + num(a.unit); if (open.has(k)) add(open, k, -a.qty); if (num(a.ends) && num(a.ends) <= now && late.has(Number(a.id))) add(late, Number(a.id), -a.qty); }
        for (const [k, n] of open) {
          const id = Number(k.split("|")[0]); let left = n;
          for (const m of [back, late]) { const t = Math.min(Math.max(0, left), Math.max(0, m.get(id) || 0)); if (t) { left -= t; add(m, id, -t); } }
          if (left > 0) add(way, id, left);
        }
      }
      // sale mails come up to an hour after the sale, so some of them are units the saved list had already left out:
      // what was posted at that price and was neither listed, sold nor returned when the list was read
      const groups = new Map();
      for (const a of list) { const k = a.id + "|" + a.unit; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
      for (const as of groups.values()) {
        const id = Number(as[0].id), unit = num(as[0].unit);
        let posted = 0, before = 0, after = 0;
        for (const e of mine) {
          const q = num(e.qty);
          if (!q || idOf(e) !== id) continue;
          if (e.kind === "post") { if (num(e.unit) === unit) posted += q; }
          else if (e.kind === "sell") { if (Math.abs(num(e.total) / q - unit) < 0.5) { if (num(e.t) > at) after += q; else before += q; } }
          else if (num(e.t) <= at) before += q;
        }
        let left = after - Math.max(0, posted - before - as.reduce((n, a) => n + a.qty, 0));
        for (const a of as) { const n = Math.min(a.qty, Math.max(0, left)); a.qty -= n; left -= n; }
      }
      const auctions = {}, mail = Object.fromEntries(E(c.items && c.items.mail)), on = [];
      for (const [id, n] of way) mail[id] = num(mail[id]) + n;
      for (const a of list) {
        if (!(a.qty > 0)) continue;
        const ends = num(a.ends);
        if (!ends || ends > now) { on.push(a); auctions[a.id] = (auctions[a.id] || 0) + a.qty; }
        else if (mailAt < ends + MAIL_LAG) mail[a.id] = num(mail[a.id]) + a.qty;
      }
      chars[name] = Object.assign({}, c, { auctionList: on, items: Object.assign({}, c.items, { auctions: auctions, mail: mail }) });
    }
    return Object.assign({}, db, { chars: chars });
  }
  // Auction mails whose item the addon could not tell (gear with a suffix, "Simple Britches of the Eagle", or an item Blizzard has no name for)
  // carry only the mail's name, and would count nowhere. The posting they answer knows the item: same character, at most 49 h earlier, the
  // same price for a sale, and a name that begins the mail's name (or that nobody knows).
  function withIds(db, names) {
    if (!names.length || !db.events) return db;
    const byId = new Map(names.map((r) => [Number(r.id), String(r.name).toLowerCase()])), known = new Set(byId.values()), num = (v) => Number(v) || 0;
    const evs = Object.values(db.events), lost = (e) => e && e.id == null && e.name && ["sell", "expired", "cancelled"].includes(e.kind) && !known.has(String(e.name).toLowerCase());
    if (!evs.some(lost)) return db;
    const posts = evs.filter((e) => e && e.kind === "post" && e.id != null);
    return Object.assign({}, db, { events: evs.map((e) => {
      if (!lost(e)) return e;
      const name = String(e.name).toLowerCase();
      const hit = posts.filter((p) => { const n = byId.get(Number(p.id)); return p.char === e.char && num(p.t) <= num(e.t) && num(e.t) - num(p.t) <= 49 * 3600 && (!n || name.startsWith(n + " ")) && (e.kind === "sell" ? Math.abs(num(e.total) / (num(e.qty) || 1) - num(p.unit)) < 0.5 : !!n); });
      return new Set(hit.map((p) => Number(p.id))).size === 1 ? Object.assign({}, e, { id: Number(hit[0].id) }) : e;
    }) });
  }
  dash.calc("gamedb", { inputs: ["gamefile"], fn: (g) => { const names = (DS.get("names") || {}).data || []; return g[0] ? [auctionsNow(withIds(g[0], names), names, Date.now() / 1000)] : []; } });
  // an auction that ends while the page is open leaves the auction house there too
  let endsSeen = Date.now() / 1000;
  setInterval(() => {
    const db = ((DS.get("gamefile") || {}).data || [])[0], from = endsSeen, now = Date.now() / 1000;
    endsSeen = now;
    if (db && E(db.chars).some(([, c]) => E(c && c.auctionList).some(([, a]) => a.ends > from && a.ends <= now))) changed();
  }, 60000);
  // the joint fund's character (Legacy.lua fund.char) is kept apart: its gold, items and trades never count as yours
  const fundChar = (db) => (db && db.legacy && db.legacy.fund && db.legacy.fund.char ? String(db.legacy.fund.char) : null);
  dash.calc("holdings_all", {
    inputs: ["gamedb"],
    fn: (g) => {
      const db = g[0]; if (!db) return [];
      const out = [];
      for (const [name, c] of E(db.chars)) {
        const items = {}, I = c.items || {};
        ["bags", "bank", "mail", "auctions", "equipped"].forEach((k, loc) => { for (const [id, n] of E(I[k])) (items[id] || (items[id] = [0, 0, 0, 0, 0]))[loc] += Number(n) || 0; });
        for (const k of Object.keys(items)) if (!items[k].some(Boolean)) delete items[k];
        const at = Math.max(0, ...Object.values(c.at || {}).map(Number).filter(isFinite));
        out.push({ id: name, char: name, cls: c.class || null, money: Number(c.money) || 0, items: items, at: at ? at * 1000 : null, src: "addon" });
      }
      const W = db.warband && db.warband.items;
      if (W && E(W).length) { const items = {}; for (const [id, n] of E(W)) items[id] = [0, Number(n) || 0, 0, 0, 0]; out.push({ id: "warband", char: "Warband bank", cls: null, money: 0, items: items, at: db.warband.at ? db.warband.at * 1000 : null, src: "addon" }); }
      const F = fundChar(db);
      return out.map((r) => (r.char === F ? Object.assign(r, { fund: true }) : r));
    },
  });
  dash.calc("holdings_saved", { inputs: ["holdings_all"], fn: (h) => h.filter((r) => !r.fund) });
  // one total per day: each character's gold that day, or the last known amount before it
  dash.calc("gold_saved", {
    inputs: ["gamedb"],
    fn: (g) => {
      const db = g[0]; if (!db) return [];
      const log = E(db.moneyLog).map(([d, m]) => [String(d), m]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const last = new Map(), out = [], F = fundChar(db);
      for (const [d, m] of log) {
        for (const [k, v] of E(m)) if (k !== F) last.set(k, Number(v) || 0);
        let sum = 0; for (const v of last.values()) sum += v;
        out.push({ id: d, date: d, amount: sum, src: "addon" });
      }
      // today's figure from what every character holds now (characters that never logged gold are counted too)
      const now = E(db.chars).reduce((s, [k, c]) => s + (k === F ? 0 : Number(c.money) || 0), 0), today = day(Date.now() / 1000);
      const t = out.find((r) => r.date === today);
      if (t) t.amount = now; else out.push({ id: today, date: today, amount: now, src: "addon" });
      return out;
    },
  });
  // the fund character's gold per day (last known amount on or before each day), for the fund report
  dash.calc("fund_gold", {
    inputs: ["gamedb"],
    fn: (g) => {
      const db = g[0], F = fundChar(db); if (!F) return [];
      const out = E(db.moneyLog).filter(([, m]) => m && m[F] != null).map(([d, m]) => ({ id: String(d), date: String(d), amount: Number(m[F]) || 0 })).sort((a, b) => (a.date < b.date ? -1 : 1));
      const c = db.chars && db.chars[F], today = day(Date.now() / 1000);
      if (c) { const t = out.find((r) => r.date === today); if (t) t.amount = Number(c.money) || 0; else out.push({ id: today, date: today, amount: Number(c.money) || 0 }); }
      return out;
    },
  });
  // your own full AH scan from the addon (Scan AH button): {t, auctions, p: Map(item id -> [lowest, next level, units at lowest, all units, listings,
  //   bulk price (unit-weighted median), cheap units (80% of it or less), their cost, first price above them])}; the last four from addon v0.4.3
  dash.calc("scan_saved", {
    inputs: ["gamedb"],
    fn: (g) => {
      const s = g[0] && g[0].scan;
      if (!s || !s.p || !s.t) return [];
      const p = new Map();
      for (const [id, v] of E(s.p)) { const a = Array.isArray(v) ? v : [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => v[i]); p.set(Number(id), a.map((x) => (x == null ? null : Number(x)))); }
      return [{ t: Number(s.t) * 1000, auctions: s.auctions || null, p: p }];
    },
  });
  // prices seen when you searched or browsed the AH (addon v0.5.7): seen[item id] = {lowest, units, listings, time}
  dash.calc("seen_saved", {
    inputs: ["gamedb"],
    fn: (g) => {
      const s = g[0] && g[0].seen;
      if (!s) return [];
      const p = new Map();
      for (const [id, v] of E(s)) { const a = Array.isArray(v) ? v : [1, 2, 3, 4].map((i) => v[i]); if (Number(a[0]) > 0 && Number(a[3]) > 0) p.set(Number(id), { min: Number(a[0]), qty: Number(a[1]) || null, n: Number(a[2]) || null, t: Number(a[3]) * 1000 }); }
      return p.size ? [{ p: p }] : [];
    },
  });
  dash.calc("skills_saved", {
    inputs: ["gamedb"],
    fn: (g) => {
      const db = g[0]; if (!db) return [];
      const best = new Map();
      for (const [, c] of E(db.chars)) for (const [p, l] of E(c.profs)) best.set(String(p), Math.max(best.get(String(p)) || 0, Number(l) || 0));
      return [...best].map(([p, lvl]) => ({ id: p, p: p, lvl: lvl, src: "addon" }));
    },
  });
  // profession and item cooldowns per character (addon v0.5.6: chars[name].cd[key] = {name, ready (epoch s, 0 = ready), dur, at})
  const CD_WRAP = 4294967296;   // 2^32 ms
  // Only what a character can make: all transmutes share one cooldown, so the game reports it for unlearned recipes too. v0.5.16 saves
  // learned = true on a recipe (key r<id>); one saved before that counts only when the character has made its item.
  const CD_SKIP = new Set(["Transmute: Mithril to Truesilver", "Transmute: Iron to Gold"]);   // can be made, not worth tracking
  dash.calc("cooldowns_saved", {
    inputs: ["gamedb", "recipes"],
    fn: (g, recipes) => {
      const db = g[0]; if (!db) return [];
      const out = [], made = new Set(), makes = new Map(recipes.map((r) => [r.name, r.out]));
      for (const [, e] of E(db.events)) if (e && e.kind === "craft_made") made.add(e.char + "|" + e.id);
      for (const [name, c] of E(db.chars)) for (const [k, v] of E(c.cd)) {
        if (!v || typeof v !== "object" || CD_SKIP.has(v.name)) continue;
        if (k[0] === "r" && v.learned !== true && !made.has(name + "|" + makes.get(v.name))) continue;
        let ready = (Number(v.ready) || 0) * 1000;
        const at = (Number(v.at) || 0) * 1000;
        // a cooldown started before the PC's last restart comes back from the game 2^32 ms (49d 17h 2m 47s) too late; no real cooldown is that long
        while (ready && at && ready - at > CD_WRAP - 7 * 864e5) ready -= CD_WRAP;
        out.push({ id: name + "|" + k, char: name, cls: c.class || null, key: k, name: String(v.name || k), ready, dur: Number(v.dur) || null, at });
      }
      return out;
    },
  });
  dash.calc("goal_saved", {
    inputs: ["gamedb"],
    fn: (g) => { const db = g[0], G = db && db.legacy && db.legacy.goal; return G && Number(G.target) > 0 ? [{ id: "goal", target: Number(G.target), by: G.by || "" }] : []; },
  });
  // joint fund (Blackrock Capital): Legacy.lua fund = { name, char, start, investors = { { name, gold (copper), date }, ... } }
  dash.calc("fund_saved", {
    inputs: ["gamedb"],
    fn: (g) => {
      const db = g[0], F = db && db.legacy && db.legacy.fund; if (!F || !F.char) return [];
      const out = [{ id: "meta", kind: "meta", name: String(F.name || "Fund"), char: String(F.char), start: String(F.start || ""), fee: Number(F.fee) > 0 && Number(F.fee) < 1 ? Number(F.fee) : 0 }];
      for (const [k, v] of E(F.investors)) if (v && Number(v.gold) > 0) out.push({ id: "inv-" + k, kind: "inv", name: String(v.name || "?"), paid: Number(v.gold), date: String(v.date || "") });
      return out;
    },
  });
  // purchases and sales from the auction house mails the addon read, plus the ones typed in before the addon existed
  dash.calc("ledger_all_chars", {
    inputs: ["gamedb", "names"],
    fn: (g, names) => {
      const db = g[0]; if (!db) return [];
      const nm = new Map(names.map((r) => [r.id, r.name])), byName = new Map(names.map((r) => [String(r.name).toLowerCase(), r.id]));
      const out = [], seen = new Map();
      // trades that look the same (two stacks sold to a vendor in one second, two auctions bought together) are separate trades; repeats are
      // already taken out in cleanEvents, so each one only gets its own key here
      const keyOf = (k) => { const n = (seen.get(k) || 0) + 1; seen.set(k, n); return n > 1 ? k + "|" + n : k; };
      for (const [k, r] of E(db.legacy && db.legacy.purchases)) {
        const id = Number(r.item_id);
        out.push({ id: "legacy-" + k, item: r.item || nm.get(id) || "Item " + id, item_id: id, unit: Number(r.unit) || 0, qty: Number(r.qty) || 0, date: r.date, time: r.time || "", how: r.how || "bought", src: "legacy" });
      }
      for (const [, e] of E(db.events)) {
        // vendor sales (addon v0.5.0) count as money received, no auction cut; buybacks take it back
        if (e.kind === "vendor" || e.kind === "buyback") {
          const vid = Number(e.id), vq = Number(e.qty) || 0, vu = Number(e.unit) || (Number(e.total) > 0 && vq ? Number(e.total) / vq : 0);
          if (!(vq > 0) || !(vu > 0) || !vid) continue;
          const vkey = keyOf("addon|" + e.char + "|" + e.kind + "|" + e.t + "|" + vid + "|" + vq);
          out.push({ id: vkey, item: nm.get(vid) || "Item " + vid, item_id: vid, unit: vu, qty: vq, date: day(Number(e.t) || Date.now() / 1000), time: e.t ? hm(Number(e.t)) : "", how: e.kind === "vendor" ? "vendored" : "buyback", src: "addon", char: e.char, key: vkey });
          continue;
        }
        if (e.kind !== "buy" && e.kind !== "sell") continue;
        const qty = Number(e.qty) || 0, total = Number(e.total) || 0;
        const id = e.id != null ? Number(e.id) : byName.get(String(e.name || "").toLowerCase());
        if (!(qty > 0) || !(total > 0) || id == null) continue;
        const key = keyOf("addon|" + e.char + "|" + e.kind + "|" + e.t + "|" + id + "|" + qty + "|" + total);
        // a sale is booked at what you received per item: the price minus the 5% auction cut
        // kept exact (not rounded to whole copper) so qty × unit is what was really paid or received; amounts are rounded only when shown
        const unit = e.kind === "sell" ? (total - (Number(e.cut) || 0)) / qty : total / qty;
        out.push({ id: key, item: nm.get(id) || e.name || "Item " + id, item_id: id, unit: unit, qty: qty, date: day(Number(e.t) || Date.now() / 1000), time: e.t && !e.hand ? hm(Number(e.t)) : "", how: e.kind === "sell" ? "sold" : "bought", src: e.hand ? "hand" : "addon", char: e.char, key: key });
      }
      return out;
    },
  });
  dash.calc("ledger_saved", { inputs: ["ledger_all_chars", "gamedb"], fn: (l, g) => { const F = fundChar(g[0]); return F ? l.filter((r) => r.char !== F) : l; } });
  dash.calc("ledger_fund", { inputs: ["ledger_all_chars", "gamedb"], fn: (l, g) => { const F = fundChar(g[0]); return F ? l.filter((r) => r.char === F) : []; } });
  // deposits (user 2026-12-08): a listing's deposit comes back when it sells and is lost when it expires or is cancelled.
  // kind "lost" = one expired/cancelled event; kind "listed" = what is on the AH now (lost if it doesn't sell).
  // Deposit per unit: the posting's own deposit (addon v0.5.8), else the latest posting of that item with a deposit,
  // else the deposit on a sale mail of that item (the sale mail shows the deposit that came back); dep null = unknown.
  dash.calc("deposits_all", {
    inputs: ["gamedb", "names"],
    fn: (g, names) => {
      const db = g[0]; if (!db || !db.events) return [];
      const byName = new Map(names.map((r) => [String(r.name).toLowerCase(), r.id])), nm = new Map(names.map((r) => [r.id, r.name]));
      const ev = Object.values(db.events).map((e) => Object.assign({}, e, { t: Number(e.t) || 0, qty: Number(e.qty) || 0, id: e.id != null ? Number(e.id) : byName.get(String(e.name || "").toLowerCase()) }))
        .filter((e) => e.id != null && ["post", "sell", "expired", "cancelled"].includes(e.kind)).sort((a, b) => a.t - b.t);
      const postRate = new Map(), anyPost = new Map(), saleRate = new Map(), out = [];
      for (const e of ev) {
        const dep = Number(e.deposit) || 0;
        if (e.kind === "post" && dep > 0 && e.qty > 0) { postRate.set(e.char + "|" + e.id, { r: dep / e.qty, src: "posting" }); anyPost.set(e.id, { r: dep / e.qty, src: "posting" }); }
        else if (e.kind === "sell" && dep > 0 && e.qty > 0) saleRate.set(e.id, { r: dep / e.qty, src: "sale mail" });
      }
      // rates known by the time of each event first; then fall back to any rate seen for the item (deposits barely change)
      const seenPost = new Map(), seenSale = new Map();
      const rateFor = (char, id, early) => early.post.get(char + "|" + id) || anyPost.get(id) || early.sale.get(id) || saleRate.get(id) || null;
      for (const e of ev) {
        const dep = Number(e.deposit) || 0;
        if (e.kind === "post" && dep > 0 && e.qty > 0) seenPost.set(e.char + "|" + e.id, { r: dep / e.qty, src: "posting" });
        else if (e.kind === "sell" && dep > 0 && e.qty > 0) seenSale.set(e.id, { r: dep / e.qty, src: "sale mail" });
        else if (e.kind === "expired" || e.kind === "cancelled") {
          const q = e.qty || 1, R = rateFor(e.char, e.id, { post: seenPost, sale: seenSale });
          out.push({ id: "dep|" + e.char + "|" + e.kind + "|" + e.t + "|" + e.id + "|" + out.length, kind: "lost", how: e.kind, char: e.char, item_id: e.id, item: nm.get(e.id) || e.name || "Item " + e.id, qty: q,
            unit: R ? Math.round(R.r) : null, dep: R ? Math.round(R.r * q) : null, src: R ? R.src : null, t: e.t, date: day(e.t || Date.now() / 1000), time: e.t ? hm(e.t) : "" });
        }
      }
      for (const [ck, c] of E(db.chars)) for (const [, a] of E(c && c.auctionList)) {
        const id = Number(a && a.id), q = Number(a && a.qty) || 1; if (!id) continue;
        const R = postRate.get(ck + "|" + id) || anyPost.get(id) || saleRate.get(id) || null;
        out.push({ id: "dep|" + ck + "|listed|" + id + "|" + (a.ends || ""), kind: "listed", char: ck, item_id: id, item: nm.get(id) || "Item " + id, qty: q, unit: R ? Math.round(R.r) : null, dep: R ? Math.round(R.r * q) : null, src: R ? R.src : null, ends: Number(a.ends) || null });
      }
      return out;
    },
  });
  dash.calc("deposits_saved", { inputs: ["deposits_all", "gamedb"], fn: (d, g) => { const F = fundChar(g[0]); return F ? d.filter((r) => r.char !== F) : d; } });
  dash.calc("deposits_fund", { inputs: ["deposits_all", "gamedb"], fn: (d, g) => { const F = fundChar(g[0]); return F ? d.filter((r) => r.char === F) : []; } });

  // ---------- connecting the file: picked once, remembered by this browser, read again on every visit and when you come back to the tab ----------
  const IDB = {
    open: () => new Promise((res, rej) => { const r = indexedDB.open("ahtracker", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
    get: async (k) => { const d = await IDB.open(); return new Promise((res, rej) => { const r = d.transaction("kv").objectStore("kv").get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    put: async (k, v) => { const d = await IDB.open(); return new Promise((res, rej) => { const t = d.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); },
    del: async (k) => { const d = await IDB.open(); return new Promise((res) => { const t = d.transaction("kv", "readwrite"); t.objectStore("kv").delete(k); t.oncomplete = () => res(); }); },
  };
  const canPick = "showOpenFilePicker" in window;
  const S = { handle: null, live: false, mtime: 0, loadedAt: 0, name: "", state: "none", msg: "" };   // live: the last read came straight from your PC (not the kept copy)
  window.GAMEFILE = { loaded: () => S.state === "ok" };

  // Expired / cancelled mails looted stack by stack (user 2026-12-10): addons before v0.5.10 logged the same mail again each time
  // its item count went down (70, then 60, 40, 20) and once more with the subject's name "Item (70)" when the last stack was
  // taken. The subject's "(N)" is the mail's real quantity; a later event of the same mail (same character, kind and item,
  // arriving within 15 s of a kept one, no more units) is dropped, unless it still fits in what was posted and not sold.
  function cleanEvents(db) {
    let NI = null; const nameIds = () => NI || (NI = new Map(((DS.get("names") || {}).data || []).map((r) => [String(r.name).toLowerCase(), Number(r.id)])));
    const E0 = db && db.events; if (!E0 || typeof E0 !== "object") return;
    const keys = Object.keys(E0), drop = new Set(), num = (v) => Number(v) || 0;
    const nm = (e) => String(e.name || "").toLowerCase(), posted = new Map(), sold = new Map();
    for (const k of keys) {
      const e = E0[k]; if (!e) continue;
      if ((e.kind === "expired" || e.kind === "cancelled") && e.id == null) {
        const m = String(e.name || "").match(/^(.*\S) \((\d+)\)$/);
        if (m) { e.name = m[1]; e.qty = Number(m[2]); }
      }
      const g = e.char + "|" + nm(e);
      if (e.kind === "post") posted.set(g, (posted.get(g) || 0) + num(e.qty));
      else if (e.kind === "sell") sold.set(g, (sold.get(g) || 0) + num(e.qty));
    }
    // posts may only carry the id; map ids to names seen on the same character's events
    const idName = new Map(); for (const k of keys) { const e = E0[k]; if (e && e.id != null && e.name) idName.set(e.char + "|" + e.id, String(e.name).toLowerCase()); }
    for (const k of keys) { const e = E0[k]; if (e && e.kind === "post" && !e.name && e.id != null && idName.has(e.char + "|" + e.id)) { const g = e.char + "|" + idName.get(e.char + "|" + e.id); posted.set(g, (posted.get(g) || 0) + num(e.qty)); } }
    const back = keys.filter((k) => E0[k] && (E0[k].kind === "expired" || E0[k].kind === "cancelled"))
      .sort((a, b) => num(E0[a].t) - num(E0[b].t) || num(E0[b].qty) - num(E0[a].qty));
    // first pass: an event within 15 s of the mail's first event with no more units is a repeat candidate; the rest count as used
    const last = new Map(), used = new Map(), cand = [];
    for (const k of back) {
      const e = E0[k], g = e.char + "|" + nm(e), gk = g + "|" + e.kind, q = num(e.qty) || 1, L = last.get(gk);
      if (L && num(e.t) - L.t <= 15 && q <= L.q) { cand.push([k, g, q]); continue; }
      last.set(gk, { t: num(e.t), q: q }); used.set(g, (used.get(g) || 0) + q);
    }
    // second pass: a candidate stays only when the item's postings leave room for it after every other return and sale
    for (const [k, g, q] of cand) {
      const room = (posted.get(g) || 0) - (sold.get(g) || 0) - (used.get(g) || 0);
      if (posted.get(g) > 0 && q <= room) used.set(g, (used.get(g) || 0) + q); else drop.add(k);
    }
    // Sale mails the addon logged again at every look in the mailbox (before v0.5.13, when identical sales from two separate times lay there
    // together): a sale within 15 s of an identical one is dropped when the character sold and got back more of the item than it posted.
    // The older ones are the repeats, so the newest are kept first. Without any posting on record nothing is dropped.
    const idsOf = new Map(); for (const k of keys) { const e = E0[k]; if (e && e.id != null && e.name) idsOf.set(nm(e), Number(e.id)); }
    const itemOf = (e) => (e.id != null ? Number(e.id) : idsOf.has(nm(e)) ? idsOf.get(nm(e)) : nameIds().get(nm(e)));
    const P = new Map(), U = new Map(), twins = new Map(), sCand = [], add = (m, g, q) => m.set(g, (m.get(g) || 0) + q);
    for (const k of keys) {
      const e = E0[k]; if (!e || drop.has(k) || !["post", "sell", "expired", "cancelled"].includes(e.kind)) continue;
      const g = e.char + "|" + itemOf(e);
      if (e.kind === "post") add(P, g, num(e.qty));
      else if (e.kind !== "sell") add(U, g, num(e.qty) || 1);
      else { const s = [g, e.qty, e.total].join("|"); if (!twins.has(s)) twins.set(s, []); twins.get(s).push([k, g, num(e.qty), num(e.t)]); }
    }
    for (const l of twins.values()) l.sort((a, b) => a[3] - b[3]).forEach((x, i) => { if (i && x[3] - l[i - 1][3] <= 15) sCand.push(x); else add(U, x[1], x[2]); });
    for (const [k, g, q] of sCand.sort((a, b) => b[3] - a[3])) { if (P.has(g) && (U.get(g) || 0) + q > P.get(g)) drop.add(k); else add(U, g, q); }
    // items the addon booked as "used" in the same seconds they were posted (before v0.5.13): they are on the auction house, not used up
    const posts = new Map(); for (const k of keys) { const e = E0[k]; if (e && e.kind === "post" && e.id != null) { const g = e.char + "|" + e.id + "|" + num(e.qty); if (!posts.has(g)) posts.set(g, []); posts.get(g).push(num(e.t)); } }
    for (const k of keys) { const e = E0[k]; if (e && e.kind === "used" && (posts.get(e.char + "|" + e.id + "|" + num(e.qty)) || []).some((t) => Math.abs(t - num(e.t)) <= 3)) drop.add(k); }
    db.repeats = drop.size;   // shown in Info > Inputs > Gold check
    // an array must stay without holes: LUA.entries maps it, and a hole breaks every for-of over the events (PR #50)
    if (Array.isArray(E0)) db.events = E0.filter((_, i) => !drop.has(String(i))); else for (const k of drop) delete E0[k];
  }

  // Trades the addon never saw (mail collected on a PC without it), added by hand in Legacy.lua as events = { ... } in the
  // addon's own event format. They join the recorded events here, so every table and total counts them (user 2027-01-01).
  function addHandEvents(db) {
    const extra = E(db.legacy && db.legacy.events).map(([, e]) => e).filter((e) => e && e.kind && e.char).map((e) => Object.assign({}, e, { hand: true }));
    if (extra.length) db.events = Object.values(db.events || {}).concat(extra);
  }

  async function readFile(file) {
    if (file.lastModified === S.mtime && S.state === "ok") return;
    const text = await file.text();
    const root = window.LUA.parse(text), db = root.WoWForeverCompanionDB;
    if (!db || !db.chars) throw new Error("This does not look like WoWForeverCompanion.lua");
    addHandEvents(db);
    cleanEvents(db);
    S.mtime = file.lastModified; S.loadedAt = Date.now(); S.name = file.name; S.state = "ok"; S.msg = "";
    set("gamefile", { status: "ok", data: [db] });
    // a copy is kept in this browser (on your PC only), so the page shows it on the next visit even when the file cannot be re-read by itself
    try { await IDB.put("lastfile", { text: text, name: file.name, mtime: file.lastModified }); } catch (e) { /* ignore */ }
    changed();
    paint();
  }
  // Read the connected file. WoW replaces the file when it saves (logout or /reload), so a read can fail for a moment:
  // then the page keeps what it showed and tries again a few seconds later instead of giving up.
  let retry = null;
  async function readHandle(ask, tries) {
    if (!S.handle) return;
    let p = await S.handle.queryPermission({ mode: "read" });
    if (p !== "granted" && ask) p = await S.handle.requestPermission({ mode: "read" });
    if (p !== "granted") { S.live = false; if (S.state !== "ok") S.state = "ask"; S.needAllow = true; paint(); return; }
    S.needAllow = false;
    try { await readFile(await S.handle.getFile()); S.live = true; S.checkedAt = Date.now(); paint(); }
    catch (e) {
      S.live = false;
      if ((tries || 0) < 5) { clearTimeout(retry); retry = setTimeout(() => readHandle(false, (tries || 0) + 1), 3000); return; }
      if (S.state !== "ok") S.state = "error";
      S.msg = e && e.message ? e.message : String(e); paint();
    }
  }
  async function pick() {
    try {
      const [h] = await window.showOpenFilePicker({ id: "wowsv", types: [{ description: "WoW saved variables", accept: { "text/plain": [".lua"] } }], multiple: false });
      S.handle = h; S.mtime = 0;
      await IDB.put("gamefile", h);
      await readHandle(true);
    } catch (e) { if (e && e.name !== "AbortError") { S.state = "error"; S.msg = e.message; paint(); } }
  }
  async function forget() {
    await IDB.del("gamefile"); await IDB.del("lastfile");
    S.handle = null; S.live = false; S.needAllow = false; S.state = "none"; S.mtime = 0;
    set("gamefile", { status: "ok", data: [] }); changed(); paint();
  }
  function btn(text, fn) { const b = document.createElement("button"); b.type = "button"; b.className = "btn sm"; b.textContent = text; b.onclick = fn; return b; }
  function paint() {
    const el = document.getElementById("gamefile");
    if (!el) return;
    const span = (cls, t) => { const s = document.createElement("span"); s.className = cls; s.textContent = t; return s; };
    const kids = [span("lbl", "Your game file")];
    const hm = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
    const once = () => btn(S.state === "ok" ? "Pick the file again" : "Pick the file (any folder)", () => (canPick && S.state === "ok" ? pick() : input.click()));
    if (S.state === "ok") {
      const live = S.live;
      const s = span("pill", "✓ Saved by the game " + hm(S.mtime) + (live ? "" : " (kept copy)")); s.dataset.tone = "up";
      s.title = S.name + "\n" + (live ? "Read from your PC. Checked again every 20 seconds and whenever you come back to this page." : "The last file read, kept in this browser on your PC.");
      if (!live) s.dataset.tone = "";
      kids.push(s);
      if (S.needAllow) kids.push(btn("Allow reading the file again", () => readHandle(true)));
      if (live) kids.push(btn("Read again", () => readHandle(true)));
      else kids.push(once());
      kids.push(btn("Forget this file", forget));
    } else if (S.state === "ask") {
      kids.push(btn("Allow reading " + (S.handle ? S.handle.name : "the file"), () => readHandle(true)), span("sm", "The browser asks once per visit unless you choose \"Allow on every visit\"."));
    } else {
      if (S.state === "error") { const s = span("pill", "Could not read the file: " + S.msg); s.dataset.tone = "down"; kids.push(s); }
      if (canPick) kids.push(btn("Connect WoWForeverCompanion.lua", pick));
      const where = span("sm why", "Where is it?");
      where.title = ("Find it in World of Warcraft\\_forever_\\WTF\\Account\\<your account>\\SavedVariables. It stays on your PC; only this page in your browser reads it. Chrome does not let pages connect to files under Program Files: then use Pick the file (the page keeps the last copy and shows it on later visits; pick again after playing to update).");
      kids.push(once(), where);
    }
    el.replaceChildren(...kids);
  }
  const input = document.createElement("input");
  input.type = "file"; input.accept = ".lua"; input.hidden = true;
  input.addEventListener("change", async () => { const f = input.files && input.files[0]; if (!f) return; S.mtime = 0; try { await readFile(f); } catch (e) { S.state = "error"; S.msg = e.message; paint(); } input.value = ""; });
  document.body.append(input);
  async function boot() {
    paint();
    if (canPick) { try { S.handle = (await IDB.get("gamefile")) || null; } catch (e) { S.handle = null; } }
    if (S.handle) { await readHandle(false); if (!S.live && !S.needAllow) await new Promise((r) => setTimeout(r, 1500)).then(() => readHandle(false)); }
    if (S.state !== "ok") {   // no connected file (or not allowed yet): show the last copy kept in this browser
      try { const c = await IDB.get("lastfile"); if (c && c.text) await readFile({ text: async () => c.text, name: c.name, lastModified: c.mtime }); } catch (e) { /* ignore */ }
    }
    paint();
  }
  // read again when you come back to the page, and every 20 seconds while it is open (cheap: only re-parsed when WoW saved a newer file)
  const again = () => { if (document.visibilityState === "visible" && S.handle) readHandle(false); };
  window.addEventListener("focus", again);
  document.addEventListener("visibilitychange", again);
  setInterval(again, 20000);

  // ---------- addon prices: the page writes the newest Prices.lua into the addon folder (picked once, read + write) ----------
  // The addon cannot reach the internet; WoW loads Prices.lua at the next /reload or login.
  const canDir = "showDirectoryPicker" in window;
  const A = { dir: null, state: "none", msg: "", fileT: 0, siteT: 0, wroteAt: 0, busy: false };
  const stampOf = (text) => { const m = /\bt = (\d+),/.exec(text.slice(0, 2000)); return m ? Number(m[1]) : 0; };
  const hmA = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
  async function syncPrices(ask) {
    if (!A.dir || A.busy) return;
    A.busy = true;
    try {
      let p = await A.dir.queryPermission({ mode: "readwrite" });
      if (p !== "granted" && ask) p = await A.dir.requestPermission({ mode: "readwrite" });
      if (p !== "granted") { A.state = "ask"; return; }
      try { await A.dir.getFileHandle("WoWForeverCompanion.toc"); }
      catch (e) { A.state = "error"; A.msg = "This is not the WoWForeverCompanion folder"; return; }
      let cur = "";
      try { cur = await (await (await A.dir.getFileHandle("Prices.lua")).getFile()).text(); } catch (e) { cur = ""; }
      A.fileT = stampOf(cur);
      const r = await fetch("data/Prices.lua?v=" + Date.now(), { cache: "no-store" });
      if (!r.ok) throw new Error("The site has no Prices.lua yet");
      const text = await r.text();
      A.siteT = stampOf(text);
      if (!A.siteT) throw new Error("The site's Prices.lua has no time stamp");
      if (A.siteT > A.fileT) {
        const w = await (await A.dir.getFileHandle("Prices.lua", { create: true })).createWritable();
        await w.write(text); await w.close();
        A.fileT = A.siteT; A.wroteAt = Date.now();
      }
      A.state = "ok"; A.msg = "";
    } catch (e) { A.state = "error"; A.msg = e && e.message ? e.message : String(e); }
    finally { A.busy = false; paintA(); }
  }
  async function pickDir() {
    try {
      const d = await window.showDirectoryPicker({ id: "wowaddon", mode: "readwrite" });
      A.dir = d; await IDB.put("addondir", d);
      await syncPrices(true);
    } catch (e) { if (e && e.name !== "AbortError") { A.state = "error"; A.msg = e.message; paintA(); } }
  }
  async function forgetDir() { await IDB.del("addondir"); A.dir = null; A.state = "none"; paintA(); }
  function paintA() {
    const el = document.getElementById("addonsync");
    if (!el || !canDir) { if (el) el.replaceChildren(); return; }
    const span = (cls, t) => { const s = document.createElement("span"); s.className = cls; s.textContent = t; return s; };
    const kids = [span("lbl", "Addon prices")];
    if (A.state === "ok") {
      const s = span("pill", "✓ Prices.lua from " + hmA(A.fileT * 1000)); s.dataset.tone = "up";
      s.title = "Written into your addon folder" + (A.wroteAt ? " " + hmA(A.wroteAt) : "") + ". Updated by this page whenever newer prices arrive. The game loads them at /reload or login.";
      kids.push(s, btn("Forget the folder", forgetDir));
    } else if (A.state === "ask") {
      kids.push(btn("Allow updating addon prices", () => syncPrices(true)));
    } else {
      if (A.state === "error") { const s = span("pill", "Could not update: " + A.msg); s.dataset.tone = "down"; kids.push(s); }
      const b = btn("Connect the addon folder", pickDir);
      b.title = "Pick the WoWForeverCompanion folder (C:\\Users\\<you>\\WoWAddon\\WoWForeverCompanion) and allow editing on every visit.";
      kids.push(b);
    }
    el.replaceChildren(...kids);
  }
  async function bootA() {
    paintA();
    if (!canDir) return;
    try { A.dir = (await IDB.get("addondir")) || null; } catch (e) { A.dir = null; }
    if (A.dir) await syncPrices(false);
    paintA();
  }
  const againA = () => { if (document.visibilityState === "visible" && A.dir) syncPrices(false); };
  window.addEventListener("focus", againA);
  setInterval(againA, 5 * 60000);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootA); else bootA();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
