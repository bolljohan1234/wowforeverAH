// All calculations. Each one is self-contained so that readers can check the formula in Sources.
(function () {
  dash.calc("hist", {
    title: "Price history per item",
    description: "The history file with each list of per-snapshot values read as numbers.",
    inputs: ["history"],
    fn: (history) => history.map((r) => {
      const a = (v) => (typeof v === "string" ? JSON.parse(v) : v);
      return { id: Number(r.id), m: a(r.m), d: a(r.d), q: a(r.q), n: a(r.n), o: a(r.o), x: a(r.x) };
    }),
  });

  dash.calc("latest", {
    title: "Latest prices",
    description: "Newest prices: one row per item that has listings. From your own AH scan (addon) when it is newer than the collector's newest snapshot, otherwise from that snapshot.",
    inputs: ["hist", "snaps", "names", "scan_saved", "seen_saved"],
    fn: (history, snaps, names, scan, seen) => {
      const K = snaps.length;
      if (!K) return [];
      const last = K - 1, tNow = snaps[last].t;
      const nm = new Map(names.map((r) => [r.id, r.name])), vd = new Map(names.map((r) => [r.id, r.vendor == null ? null : Number(r.vendor)])), qm = new Map(names.map((r) => [r.id, r.q == null ? null : Number(r.q)]));
      const out = [], S = scan[0] && scan[0].t > tNow ? scan[0] : null, SEEN = seen[0] ? seen[0].p : null;   // items your scan did not see keep Blizzard's newest price
      for (const r of history) {
        const base = { q: qm.has(r.id) ? qm.get(r.id) : null, id: r.id, name: nm.get(r.id) || "Item " + r.id, vendor: vd.has(r.id) ? vd.get(r.id) : null, sold: r.o[last], exp: r.x[last] };
        const s = S ? S.p.get(r.id) : null;
        const v = SEEN ? SEEN.get(r.id) : null;   // a price seen at the AH (search or browse) wins when it is the newest
        if (v && v.t > Math.max(tNow, S ? S.t : 0)) {
          out.push(Object.assign(base, { min: v.min, med: r.d[last] != null ? r.d[last] : v.min, qty: v.qty != null ? v.qty : r.q[last], n: v.n != null ? v.n : r.n[last], t: v.t, src: "seen" }));
        } else if (s && s[0] > 0) {
          out.push(Object.assign(base, { min: s[0], med: s[5] != null ? s[5] : r.d[last] != null ? r.d[last] : s[0], qty: s[3], n: s[4], t: S.t, src: "scan", scan: s }));
        } else {
          if (r.m[last] == null) continue;
          out.push(Object.assign(base, { min: r.m[last], med: r.d[last], qty: r.q[last], n: r.n[last], t: tNow, src: "api" }));
        }
      }
      return out;
    },
  });

  // Soulbound items can never be sold on the auction house, so they are left out everywhere: anything equipped (worn gear is bound),
  // items Blizzard's data marks as Binds when picked up, Binds to Account or Quest, and bound units the addon reports per character (c.bound, if present).
  dash.calc("holdings_tradeable", {
    title: "What you hold that can be sold",
    description: "The game file's holdings without soulbound items: equipped gear, items that bind when picked up or to the account, quest items, and units the addon reports as bound.",
    inputs: ["holdings_saved", "cats"],
    fn: (saved, cats) => tradeableOnly(saved, cats),
  });
  // the same for the fund character only (Blackrock Capital)
  dash.calc("fund_hold", {
    title: "What the fund character holds that can be sold",
    inputs: ["holdings_all", "cats"],
    fn: (all, cats) => tradeableOnly(all.filter((c) => c.fund), cats),
  });
  function tradeableOnly(saved, cats) {
      const BOUND = new Set(cats.filter((c) => c.bind === "Binds when picked up" || c.bind === "Binds to Account" || c.cls === "Quest").map((c) => c.id));
      return saved.map((c) => {
        const items = typeof c.items === "string" ? JSON.parse(c.items) : c.items || {}, bound = c.bound || {}, out = {};
        for (const [k, v] of Object.entries(items)) {
          if (BOUND.has(Number(k))) continue;
          const a = v.slice(); a[4] = 0;                                    // equipped
          let b = Number(bound[k]) || 0;
          for (let i = 0; i < 4 && b > 0; i++) { const t = Math.min(a[i], b); a[i] -= t; b -= t; }
          if (a.some(Boolean)) out[k] = a;
        }
        return Object.assign({}, c, { items: out });
      });
  }

  dash.calc("hold_totals", {
    title: "Units in the game, per item",
    description: "Total units of each item across all characters (bags, bank, mail, auctions), soulbound items left out. Empty until the game file is read.",
    inputs: ["holdings_tradeable"],
    fn: (saved) => {
      const m = new Map();
      for (const c of saved) { const items = typeof c.items === "string" ? JSON.parse(c.items) : c.items || {}; for (const [k, v] of Object.entries(items)) m.set(Number(k), (m.get(Number(k)) || 0) + v.reduce((a, b) => a + b, 0)); }
      return [...m].map(([id, total]) => ({ id: id, total: total }));
    },
  });

  const OUT = (e) => e.how === "sold" || e.how === "vendored";   // units that left you for money

  // What happened to items besides buying and selling on the AH (addon v0.5.0): vendored, used in crafting, used up, traded.
  dash.calc("item_flows", {
    title: "Where items went",
    description: "Units per item that left your characters other than by an AH sale: vendored (minus buybacks), used in crafting, disenchanted, used up, traded, put in the guild bank; plus units made by crafting or disenchanting. From the addon's events (v0.5.0 on).",
    inputs: ["gamedb", "fund_saved"],
    fn: (g, fund) => {
      const db = g[0]; if (!db || !db.events) return [];
      const m = new Map(), fm = fund.find((r) => r.kind === "meta"), FC = fm ? fm.char : null;   // the fund character is kept apart
      // gathering and looting right after a cast is recorded as "made" too: only a batch that used materials is crafting, the rest counts as collected
      const crafts = new Set(Object.values(db.events).filter((e) => e.kind === "craft_use").map((e) => e.char + "|" + e.craft));
      for (const e of Object.values(db.events)) {
        if (e.char === FC || (e.kind === "craft_made" && !crafts.has(e.char + "|" + e.craft))) continue;
        const k = { vendor: "vendored", buyback: "vendored", craft_use: "crafted", craft_made: "made", disenchant: "disenchanted", de_made: "dmade", used: "used", traded: "traded", guildbank: "guildbank" }[e.kind];
        if (!k || e.id == null) continue;
        const id = Number(e.id), r = m.get(id) || { id: id, vendored: 0, crafted: 0, made: 0, disenchanted: 0, dmade: 0, used: 0, traded: 0, guildbank: 0 };
        r[k] += (e.kind === "buyback" ? -1 : 1) * (Number(e.qty) || 0);
        m.set(id, r);
      }
      return [...m.values()];
    },
  });

  // Your own AH listings: what you posted, what sold and what came back, per item (posts, sales, expired and cancelled events).
  dash.calc("my_listings", {
    title: "My listings",
    description: "Per item: units posted and the average price, units sold and the average price they sold at (before the 5% cut), units that expired or were cancelled and the price they were listed at, and the deposits lost on them. The fund character's listings are left out.",
    inputs: ["gamedb", "names", "deposits_saved", "fund_saved"],
    fn: (g, names, deps, fund) => {
      const db = g[0]; if (!db || !db.events) return [];
      const fm = fund.find((r) => r.kind === "meta"), FC = fm ? fm.char : null;
      const byName = new Map(names.map((r) => [String(r.name).toLowerCase(), r.id])), nm = new Map(names.map((r) => [r.id, r.name]));
      const ev = Object.values(db.events).map((e) => Object.assign({}, e, { t: Number(e.t) || 0, qty: Number(e.qty) || 0, id: e.id != null ? Number(e.id) : byName.get(String(e.name || "").toLowerCase()) }))
        .filter((e) => e.id != null && e.char !== FC && ["post", "sell", "expired", "cancelled"].includes(e.kind)).sort((a, b) => a.t - b.t);
      const m = new Map(), last = new Map();
      const row = (id) => m.get(id) || { id: id, item: nm.get(id) || "Item " + id, posted: 0, postedV: 0, sold: 0, soldV: 0, back: 0, backV: 0, last: 0 };
      for (const e of ev) {
        const r = row(e.id), k = e.char + "|" + e.id;
        // addon v0.5.2 saves postings as quantity × price per item, so they are used as saved
        if (e.kind === "post" && e.unit > 0) { r.posted += e.qty; r.postedV += e.qty * Number(e.unit); last.set(k, Number(e.unit)); }
        else if (e.kind === "sell" && Number(e.total) > 0) { r.sold += e.qty || 1; r.soldV += Number(e.total); } else if (e.kind === "expired" || e.kind === "cancelled") { const pu = last.get(k); r.back += e.qty || 1; if (pu) r.backV += (e.qty || 1) * pu; else r.backN = (r.backN || 0) + (e.qty || 1); }
        r.last = Math.max(r.last, e.t);
        m.set(e.id, r);
      }
      const D = new Map();   // deposits lost (expired/cancelled) and on the AH now (lost if they don't sell), per item
      for (const d of deps) {
        const x = D.get(d.item_id) || { lost: 0, lostN: 0, unk: 0, risk: 0, riskN: 0, riskUnk: 0 };
        if (d.kind === "lost") { if (d.dep == null) x.unk += d.qty; else { x.lost += d.dep; x.lostN += d.qty; } }
        else if (d.dep == null) x.riskUnk += d.qty; else { x.risk += d.dep; x.riskN += d.qty; }
        D.set(d.item_id, x);
      }
      return [...m.values()].filter((r) => r.posted || r.sold).map((r) => Object.assign({ dep_lost: 0, dep_unk: 0, dep_risk: 0, dep_risk_n: 0, dep_risk_unk: 0 }, (() => { const x = D.get(r.id); return x ? { dep_lost: x.lost, dep_unk: x.unk, dep_risk: x.risk, dep_risk_n: x.riskN, dep_risk_unk: x.riskUnk } : {}; })(), {
        id: r.id, item: r.item, posted: r.posted, avg_post: r.posted ? Math.round(r.postedV / r.posted) : null,
        sold: r.sold, avg_sold: r.sold ? Math.round(r.soldV / r.sold) : null,
        back: r.back, avg_back: r.back - (r.backN || 0) > 0 ? Math.round(r.backV / (r.back - (r.backN || 0))) : null,
        rate: r.sold + r.back ? r.sold / (r.sold + r.back) : null, last: r.last * 1000,
      })).sort((a, b) => b.last - a.last);
    },
  });

  dash.calc("ledger_all", {
    title: "All purchases",
    description: "Every purchase, collection and sale in your private log, oldest first.",
    inputs: ["ledger_saved"],
    fn: (fromPage) => {
      const out = [];
      fromPage.forEach((r) => out.push({ key: "p" + r.id, how: ["collected", "sold", "vendored", "buyback"].includes(r.how) ? r.how : "bought", item: r.item, id: Number(r.item_id), unit: Number(r.unit) || 0, qty: Number(r.qty), date: r.date, time: r.time || "", doc: r.id, src: r.src || "" }));
      const at = (r) => r.date + " " + (r.time || "00:00");   // oldest first, by date and time
      return out.sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0));
    },
  });

  dash.calc("ledger_pl", {
    title: "Positions vs current prices",
    description: "Purchases, collections and sales grouped per item. Cost basis is the average cost of every unit you acquired (collected units cost nothing); what you still hold is valued at the lowest buyout in the newest snapshot.",
    inputs: ["ledger_all", "latest", "hold_totals", "names", "deposits_saved"],
    fn: (ledger, latest, htot, names, deps) => {
      const now = new Map(latest.map((r) => [r.id, r]));
      // once your game inventory is known, units you no longer own (used, sold outside the log) stop counting
      const inGame = htot.length ? new Map(htot.map((r) => [r.id, r.total])) : null;
      const groups = new Map();
      for (const l of ledger) {
        const g = groups.get(l.id) || { item: l.item, id: l.id, bq: 0, cq: 0, sq: 0, cost: 0, revenue: 0 };
        if (l.how === "sold" || l.how === "vendored") { g.sq += l.qty; g.revenue += l.qty * l.unit; }
        else if (l.how === "buyback") { g.sq -= l.qty; g.revenue -= l.qty * l.unit; }
        else if (l.how === "collected") g.cq += l.qty;
        else { g.bq += l.qty; g.cost += l.qty * l.unit; }
        groups.set(l.id, g);
      }
      // items in your game inventory that are not in the log count as collected (cost nothing)
      const nm = new Map(names.map((r) => [r.id, r.name]));
      // deposits lost on expired/cancelled listings are a cost of the item (user 2026-12-08); unknown deposits count 0
      for (const d of deps) {
        if (d.kind !== "lost" || !(d.dep > 0)) continue;
        const g = groups.get(d.item_id) || { item: nm.get(d.item_id) || d.item, id: d.item_id, bq: 0, cq: 0, sq: 0, cost: 0, revenue: 0 };
        g.dep = (g.dep || 0) + d.dep; groups.set(d.item_id, g);
      }
      if (inGame) for (const [id, total] of inGame) {
        if (!now.has(id) || !(total > 0)) continue;
        const g = groups.get(id) || { item: nm.get(id) || "Item " + id, id: id, bq: 0, cq: 0, sq: 0, cost: 0, revenue: 0 };
        const logQ = Math.max(0, g.bq + g.cq - g.sq);
        if (total > logQ) { g.cq += total - logQ; g.auto = total - logQ; }
        groups.set(id, g);
      }
      return [...groups.values()].map((g) => {
        const n = now.get(g.id);
        const acquired = g.bq + g.cq, logHeld = Math.max(0, acquired - g.sq - (g.auto || 0));
        const held = inGame ? Math.min(Math.max(0, acquired - g.sq), inGame.get(g.id) || 0) : logHeld;
        const unitCost = acquired ? g.cost / acquired : 0;
        const costHeld = inGame ? held * unitCost : Math.max(0, g.cost - Math.min(g.sq, acquired) * unitCost);
        const price = n ? n.min : null;
        const value = held > 0 && price != null ? price * held : null;
        const pl = value == null ? null : value - costHeld;
        const after = value == null ? null : Math.round(price * 0.95) * held;
        const after_pl = after == null ? null : after - costHeld;
        const vend = n && n.vendor != null && n.vendor > 0 ? n.vendor : null;
        // Profit = everything received from sales (after the 5% cut) minus everything paid for purchases, so it starts negative and rises as you sell
        // ... minus the deposits lost on listings that expired or were cancelled
        const dep = g.dep || 0, realized = g.revenue - g.cost - dep;
        // split into the part that was bought and the part that was collected (assumes sales and holdings mix in proportion)
        const fb = acquired ? g.bq / acquired : 0, held_b = Math.round(held * fb), sold_b = Math.round(g.sq * fb);
        const revenue_b = g.revenue * fb, realized_b = revenue_b - g.cost - dep * fb;
        // realized / unrealized, as in Blackrock Capital (user 2026-12-14): held units keep their avg cost (collected = free);
        // real = received − cost of every unit no longer held (sold, vendored or used up) − deposits lost; unreal = held at today's lowest price after the cut − their cost
        const real = realized + costHeld, unreal = held > 0 ? (after == null ? 0 : after) - costHeld : 0;
        return {
          held_b: held_b, held_c: held - held_b, sold_b: sold_b, sold_c: g.sq - sold_b, fb: fb, bought: g.bq,
          revenue_b: revenue_b, revenue_c: g.revenue - revenue_b, realized_b: realized_b, realized_c: realized - realized_b, real: real, unreal: unreal, real_b: realized_b + costHeld, real_c: realized - realized_b,
          item: g.item, id: g.id, paid: g.cost, dep: dep, qty: held, log_qty: logHeld, collected: g.cq, auto: g.auto || 0, sold: g.sq, revenue: g.revenue, realized: realized,
          cost: costHeld, avg: g.bq ? Math.round(g.cost / g.bq) : null, avg_sale: g.sq ? Math.round(g.revenue / g.sq) : null,
          vendor: vend, vendor_value: vend == null || !held ? null : vend * held, price: price, value: value, pl: pl, pct: pl == null || !costHeld ? null : pl / costHeld, med: n ? n.med : null, after: after, after_pl: after_pl, after_pct: after_pl == null || !costHeld ? null : after_pl / costHeld,
        };
      });
    },
  });

  dash.calc("portfolio", {
    title: "Portfolio summary",
    description: "Totals. real (Realized) = received from sales after the 5% cut − cost of the units no longer held − deposits lost. unreal (Unrealized) = what you hold at today's lowest buyout after the 5% cut − its cost. realized = received − everything paid − deposits lost; profit_today = realized + holdings after the cut = real + unreal.",
    inputs: ["ledger_pl", "snaps"],
    fn: (pl, snaps) => {
      const held = pl.filter((r) => r.qty > 0);
      const priced = held.filter((r) => r.value != null);
      const invested = priced.reduce((a, r) => a + r.cost, 0);
      const value = priced.reduce((a, r) => a + r.value, 0);
      const realized = pl.reduce((a, r) => a + r.realized, 0), paid = pl.reduce((a, r) => a + r.paid, 0);
      return [{
        invested: invested, value: value, pl: value - invested, paid: paid,
        pct: invested ? (value - invested) / invested : null,
        after_cut: Math.round(value * 0.95) - invested,
        profit_today: realized + Math.round(value * 0.95),
        real: pl.reduce((a, r) => a + (r.real || 0), 0), unreal: pl.reduce((a, r) => a + (r.unreal || 0), 0),
        realized: realized, total: realized + value - invested, total_pct: invested ? (realized + value - invested) / invested : null, revenue: pl.reduce((a, r) => a + r.revenue, 0),
        snapshots: snaps.length, latest: snaps.length ? snaps[snaps.length - 1].t : null,
        unpriced: held.length - priced.length,
        floor: held.reduce((a, r) => a + (r.vendor_value || 0), 0), floor_known: held.filter((r) => r.vendor_value != null).length,
      }];
    },
  });

  dash.calc("pf_items", {
    title: "Position value over time, per item",
    description: "For every item you hold or have held (logged, collected, or in the game file): how many units you owned at each snapshot times its lowest buyout then. Units used in crafting, disenchanted, used up or traded leave on their day, crafted ones arrive on theirs; any difference left against the game is assumed for the whole time, so the last point is what you hold now. A price over 10 times the item's usual price around that time is one overpriced listing and is replaced by the usual one. Value is empty when the item had no listings.",
    inputs: ["ledger_all", "hist", "snaps", "ledger_pl", "gamedb", "fund_saved"],
    fn: (ledger, history, snaps, pl, g, fund) => {
      const day = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
      const byId = new Map(history.map((r) => [r.id, r]));
      const items = new Map();
      for (const l of ledger) { if (!items.has(l.id)) items.set(l.id, { id: l.id, item: l.item, ev: [], extra: 0 }); items.get(l.id).ev.push(l); }
      for (const p of pl) if (p.qty > 0 && !items.has(p.id)) items.set(p.id, { id: p.id, item: p.item, ev: [], extra: 0 });
      // units made and used up outside trades
      const FLOW = { craft_made: 1, de_made: 1, craft_use: -1, disenchant: -1, used: -1, traded: -1, guildbank: -1 }, fm = fund.find((r) => r.kind === "meta"), FC = fm ? fm.char : null;
      for (const e of Object.values((g[0] && g[0].events) || {})) {
        const s = e && FLOW[e.kind], it = s && e.char !== FC ? items.get(Number(e.id)) : null;
        if (it) it.ev.push({ date: day(Number(e.t) * 1000), d: s * (Number(e.qty) || 0) });
      }
      const heldNow = new Map(pl.map((p) => [p.id, p.qty])), delta = (e) => (e.d != null ? e.d : OUT(e) ? -e.qty : e.qty);
      for (const it of items.values()) {
        it.ev.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
        it.extra = (heldNow.get(it.id) || 0) - it.ev.reduce((a, e) => a + delta(e), 0);   // what the records don't explain
      }
      const days = snaps.map((s) => day(s.t)), last = snaps.length - 1;
      const priceOf = (m, k) => {
        if (m[k] == null || k === last) return m[k];
        const near = m.slice(Math.max(0, k - 4), k + 5).filter((v) => v != null).sort((a, b) => a - b), mid = near[near.length >> 1];
        return near.length >= 5 && m[k] > mid * 10 ? mid : m[k];
      };
      const out = [];
      for (const it of items.values()) {
        const h = byId.get(it.id);
        if (!h) continue;
        let i = 0, sum = it.extra;
        for (let k = 0; k < snaps.length; k++) {
          while (i < it.ev.length && it.ev[i].date <= days[k]) sum += delta(it.ev[i++]);
          const q = k === last ? heldNow.get(it.id) || 0 : sum;
          if (q <= 0) continue;
          const price = priceOf(h.m, k);
          out.push({ t: snaps[k].t, id: it.id, item: it.item, qty: q, value: price == null ? null : price * q });
        }
      }
      return out;
    },
  });

  dash.calc("trends", {
    title: "Price, supply and sell-through signals",
    description: "Per item: change since the previous snapshot and 24 h ago, position against its normal price (median of the hourly lowest prices over 7 days), supply change, and estimated sales per day.",
    inputs: ["hist", "snaps", "latest", "norm"],
    fn: (history, snaps, latest, norm) => {
      const NM = new Map(norm.map((x) => [x.id, x]));   // normal price = median of one lowest buyout per hour over 7 days (norm.json)
      const H = 3600e3, K = snaps.length;
      if (!K) return [];
      const T = snaps.map((s) => s.t), last = K - 1, tNow = T[last];
      let k24 = -1, best = 1e18;
      for (let k = 0; k < last; k++) { const d = Math.abs(T[k] - (tNow - 24 * H)); if (d <= 6 * H && d < best) { best = d; k24 = k; } }
      const win = [];
      for (let k = 0; k < K; k++) if (T[k] >= tNow - 7 * 24 * H) win.push(k);
      const enough = win.length >= 4 && tNow - T[win[0]] >= 12 * H;
      const hasEst = T.map(() => false);
      for (const r of history) for (let k = 0; k < K; k++) if (!hasEst[k] && r.o[k] != null) hasEst[k] = true;
      const ks = [];
      let hrs = 0;
      for (let k = 1; k < K; k++) if (hasEst[k] && T[k] >= tNow - 24 * H) { ks.push(k); hrs += (T[k] - T[k - 1]) / H; }
      const byId = new Map(history.map((r) => [r.id, r]));
      return latest.map((L) => {
        const r = byId.get(L.id), m = r.m;
        let pk = -1;
        for (let k = L.t > tNow ? last : last - 1; k >= 0; k--) if (m[k] != null) { pk = k; break; }   // a newer own scan is compared with the newest snapshot
        let avg7 = null, sd7 = null;
        const N = NM.get(L.id);
        if (N && N.med > 0) avg7 = N.med;
        else if (!NM.size && enough) {   // fallback while norm.json is missing
          const v = [];
          for (const k of win) if (m[k] != null) v.push(m[k]);
          if (v.length >= 4) {
            avg7 = v.reduce((a, b) => a + b, 0) / v.length;
            sd7 = Math.sqrt(v.reduce((a, b) => a + (b - avg7) * (b - avg7), 0) / v.length);
          }
        }
        let sold = 0, exp = 0;
        for (const k of ks) { sold += r.o[k] || 0; exp += r.x[k] || 0; }
        const perDay = hrs > 0 ? (sold / hrs) * 24 : null;
        return {
          id: L.id, name: L.name, now: L.min, qty: L.qty, n: L.n,
          prev: pk >= 0 ? m[pk] : null,
          chg_prev: pk >= 0 && m[pk] > 0 ? (L.min - m[pk]) / m[pk] : null,
          chg24: k24 >= 0 && m[k24] > 0 ? (L.min - m[k24]) / m[k24] : null,
          avg7: avg7, dev7: avg7 ? (L.min - avg7) / avg7 : null,
          // what the normal price rests on, and whether the move is worth trusting: weak = under 3 listings now, under 24 hourly points, or within the usual swing
          nc: N ? N.c : null, nf: N ? N.f * 1000 : null, nl: N ? N.l * 1000 : null, nlo: N ? N.lo : null, nhi: N ? N.hi : null, nsw: N ? N.sw : null,
          weak: avg7 ? (!N || N.c < 24 || L.n < 3 || (N.sw != null && Math.abs((L.min - avg7) / avg7) < N.sw)) : null,
          vol7: N && N.sw != null ? N.sw : avg7 && sd7 != null ? sd7 / avg7 : null,
          supply24: k24 >= 0 && r.q[k24] > 0 ? (L.qty - r.q[k24]) / r.q[k24] : null,
          sold_day: perDay,
          exp_share: sold + exp > 0 ? exp / (sold + exp) : null,
          days_supply: perDay > 0 ? L.qty / perDay : null,
          turnover: perDay != null ? perDay * L.min : null,
        };
      });
    },
  });

  dash.calc("movers", {
    title: "Movers",
    description: "Change in lowest buyout since the previous snapshot, largest first; the page keeps items with enough listings.",
    inputs: ["trends"],
    fn: (trends) => {
      const rows = trends.filter((t) => t.chg_prev != null && t.chg_prev !== 0 && t.prev != null).sort((a, b) => b.chg_prev - a.chg_prev);
      const mk = (t, dir) => ({ id: t.id, name: t.name, prev: t.prev, now: t.now, pct: t.chg_prev, n: t.n, dir: dir });
      return [...rows.filter((t) => t.chg_prev > 0).map((t) => mk(t, "up")), ...rows.filter((t) => t.chg_prev < 0).reverse().map((t) => mk(t, "down"))];
    },
  });

  dash.calc("supply_view", {
    title: "Supply changes",
    description: "Change in units for sale over about 24 hours, items with at least 10 listings.",
    inputs: ["trends"],
    fn: (trends) => {
      const rows = trends.filter((t) => t.supply24 != null && t.n >= 10).sort((a, b) => b.supply24 - a.supply24);
      const mk = (t, dir) => ({ id: t.id, name: t.name, n: t.n, qty: t.qty, pct: t.supply24, chg24: t.chg24, now: t.now, dir: dir });
      return [...rows.filter((t) => t.supply24 > 0).map((t) => mk(t, "up")), ...rows.filter((t) => t.supply24 < 0).reverse().map((t) => mk(t, "down"))];
    },
  });

  dash.calc("sellthru_view", {
    title: "Sell-through",
    description: "Items ranked by estimated gold turnover per day (units sold per day times lowest buyout).",
    inputs: ["trends"],
    fn: (trends) =>
      trends.filter((t) => t.sold_day != null && t.sold_day > 0).sort((a, b) => b.turnover - a.turnover)
        .map((t) => ({ id: t.id, name: t.name, n: t.n, sold_day: t.sold_day, exp_share: t.exp_share, days_supply: t.days_supply, now: t.now, turnover: t.turnover })),
  });

  dash.calc("buywatch", {
    title: "Buy watch",
    description: "Items at least 8% below their normal price with at least 10 listings and a normal price of 10s or more, cheapest relative to normal first.",
    inputs: ["trends"],
    fn: (trends) =>
      trends.filter((t) => t.dev7 != null && t.dev7 <= -0.08 && t.n >= 10 && t.avg7 >= 1000).sort((a, b) => a.dev7 - b.dev7)
        .map((t) => ({ id: t.id, name: t.name, n: t.n, now: t.now, avg7: t.avg7, dev7: t.dev7, chg24: t.chg24, supply24: t.supply24, sold_day: t.sold_day })),
  });

  dash.calc("opportunity", {
    title: "Opportunity map",
    description: "Every item with a normal price: price against normal (x) and estimated sales per day (y).",
    inputs: ["trends"],
    fn: (trends) => trends.filter((t) => t.dev7 != null && t.n >= 10 && t.sold_day != null).map((t) => ({ id: t.id, name: t.name, dev7: t.dev7, sold_day: t.sold_day, now: t.now })),
  });

  dash.calc("advice", {
    title: "Hold or sell",
    description: "A simple rule-based read on each position, adjusted for Blizzard changes from the last 14 days that should move the price.",
    inputs: ["ledger_pl", "trends"],
    fn: (pl, trends) => {
      const tr = new Map(trends.map((t) => [t.id, t]));
      const nd = dash.data("news_impact"), cutoff = Date.now() - 14 * 864e5, news = new Map();
      if (nd.status === "ok") nd.data.forEach((r) => { if (r.dir && r.t && r.t >= cutoff && r.verdict !== "Opposite" && !news.has(r.id)) news.set(r.id, r); });   // newest first
      const recentChange = (id) => news.get(id);
      return pl.filter((p) => p.qty > 0).map((p) => {
        const t = tr.get(p.id);
        let text = "Not enough history yet", short = "Too early", tone = "flat";
        if (p.price == null) { text = "No listings right now"; short = "No listings"; }
        else if (t && t.dev7 != null) {
          const falling = t.chg24 != null && t.chg24 < 0;
          if (t.dev7 >= 0.1 && (p.avg == null || p.price > p.avg)) { text = "Consider selling: 10%+ above its normal price and above your avg buy price"; short = "Consider selling"; tone = "up"; }
          else if (t.dev7 >= 0.1) { text = "High vs normal but still below your buy price: wait"; short = "Wait"; tone = "flat"; }
          else if (t.dev7 <= -0.1 && falling) { text = "Below normal and still falling: hold, don't add yet"; short = "Hold, don't add"; tone = "down"; }
          else if (t.dev7 <= -0.08) { text = "Cheap vs normal and not falling: could add more"; short = "Could add more"; tone = "up"; }
          else { text = "Near normal: hold"; short = "Hold"; }
        }
        const ch = recentChange(p.id);   // a Blizzard change in the last 14 days that should move this item's price
        if (ch) {
          const when = new Date(ch.t), d = when.getFullYear() + "-" + String(when.getMonth() + 1).padStart(2, "0") + "-" + String(when.getDate()).padStart(2, "0");
          const res = ch.verdict === "As expected" || ch.verdict === "Opposite" || ch.verdict === "No clear effect" ? " So far: " + ch.verdict.toLowerCase() + "." : "";
          text += ". Blizzard change " + d + " (" + ch.kind.toLowerCase() + ") should push the price " + (ch.dir > 0 ? "up" : "down") + ": " + ch.line + res;
          if (ch.dir < 0 && /add more/i.test(short)) { short = "Hold, don't add"; tone = "down"; }
          else if (ch.dir < 0 && /^hold$/i.test(short)) { short = "Hold (nerfed)"; tone = "down"; }
          else if (ch.dir > 0 && /^consider selling/i.test(text) && ch.verdict !== "As expected") { short = "Wait (buffed)"; tone = "flat"; text = "Wait: " + text; }
          else if (ch.dir > 0 && /^hold$/i.test(short)) { short = "Hold (buffed)"; tone = "up"; }
        }
        if (t && t.weak && short !== "Hold" && short !== "Too early") text += " · the move vs normal is weak (see the vs normal hover)";
        return { item: p.item, id: p.id, avg: p.avg, price: p.price, dev7: t ? t.dev7 : null, chg24: t ? t.chg24 : null, advice: text, short: short, tone: tone, change: ch || null };
      });
    },
  });

  dash.calc("recipe_margins", {
    title: "Crafting margins",
    description: "For every recipe: reagent cost at the lowest buyout, against what the product sells for at its lowest buyout after a 5% auction cut.",
    inputs: ["recipes", "latest", "trends", "names"],
    fn: (recipes, latest, trends, names) => {
      const P = new Map(latest.map((r) => [r.id, r.min])), LN = new Map(latest.map((r) => [r.id, r.n]));
      const nm = new Map(names.map((r) => [r.id, r.name]));
      const S = new Map(trends.map((t) => [t.id, t.sold_day]));
      return recipes.map((r) => {
        const reag = typeof r.r === "string" ? JSON.parse(r.r) : r.r;
        let cost = 0; const missing = [], detail = [];
        for (const [id, q] of reag) {
          if (P.has(id)) cost += P.get(id) * q; else missing.push(nm.get(id) || "item " + id);
          detail.push({ id: id, name: nm.get(id) || "Item " + id, q: q, price: P.has(id) ? P.get(id) : null });
        }
        const out = Number(r.out), qty = Number(r.q) || 1;
        const price = P.has(out) ? P.get(out) : null;
        const ok = missing.length === 0;
        const profit = ok && price != null ? Math.round(price * qty * 0.95 - cost) : null;
        return {
          id: Number(r.id), name: r.name || nm.get(out) || "Item " + out, p: r.p, cat: r.cat || r.tier || "Other", out: out, qty: qty,
          lvl: r.lvl == null || r.lvl === "" ? null : Number(r.lvl), reag: detail, cost: ok ? cost : null, missing: missing.slice(0, 3).join(", ") + (missing.length > 3 ? "…" : ""), price: price, n: LN.get(out) || 0,
          profit: profit, margin: profit != null && cost > 0 ? profit / cost : null, sold_day: S.has(out) ? S.get(out) : null,
        };
      });
    },
  });


  dash.calc("ladder_view", {
    title: "Price ladders",
    description: "For each item, the cheapest price levels on the auction house with the units offered at each (saved by the collector).",
    inputs: ["ladder"],
    fn: (ladder) => ladder.map((r) => ({ id: Number(r.id), lv: typeof r.l === "string" ? JSON.parse(r.l) : r.l })),
  });

  dash.calc("expired_view", {
    title: "Listings that expired unsold",
    description: "Per item, over the stored sale-price window: units that disappeared from the about-to-expire bucket (probably expired unsold) with their average price, set against what units probably sold for and today's lowest price.",
    inputs: ["salesum", "latest"],
    fn: (sums, latest) => {
      const L = new Map(latest.map((r) => [r.id, r]));
      const out = [];
      for (const a of sums) {
        const l = L.get(a.id); if (!l || a.eu < 3) continue;
        const eAvg = Math.round(a.ev / a.eu), sAvg = a.su ? Math.round(a.sv / a.su) : null;
        out.push({ id: a.id, name: l.name, exp_units: a.eu, exp_avg: eAvg, sold_units: a.su, sold_avg: sAvg, exp_share: a.eu / (a.eu + a.su),
          over_sold: sAvg ? (eAvg - sAvg) / sAvg : null, over_now: l.min > 0 ? (eAvg - l.min) / l.min : null, now: l.min });
      }
      return out.sort((x, y) => y.exp_units - x.exp_units);
    },
  });

  dash.calc("ladder_gap", {
    title: "Price gap history",
    description: "Per item, the cheapest price level and the next one at each saved ladder time, the gap between them, and the share of times the gap was at least 10%.",
    inputs: ["ladderhist"],
    fn: (rows) => rows.map((r) => {
      const a = (v) => (typeof v === "string" ? JSON.parse(v) : v), t = a(r.t), p1 = a(r.p1), p2 = a(r.p2), q1 = a(r.q1);
      let n = 0, held = 0;
      for (let k = 0; k < t.length; k++) if (p1[k] != null && p2[k] != null) { n++; if ((p2[k] - p1[k]) / p1[k] >= 0.1) held++; }
      return { id: Number(r.id), t: t, p1: p1, p2: p2, q1: q1, n: n, held: n >= 2 ? held / n : null };
    }),
  });

  dash.calc("holdings_view", {
    title: "Everything you own, all characters",
    description: "Item counts per character from the game file (bags, bank, mail, auctions, equipped), joined with the lowest price now and what your log says you hold.",
    inputs: ["holdings_tradeable", "ledger_pl", "latest", "names"],
    fn: (saved, pl, latest, names) => {
      const L = new Map(latest.map((r) => [r.id, r])), N = new Map(names.map((r) => [r.id, r])), P = new Map(pl.map((r) => [r.id, r.log_qty]));
      const by = new Map();
      for (const c of saved) {
        const items = typeof c.items === "string" ? JSON.parse(c.items) : c.items || {};
        for (const [k, v] of Object.entries(items)) {
          const id = Number(k); let r = by.get(id);
          if (!r) { r = { id: id, loc: [0, 0, 0, 0, 0], chars: [] }; by.set(id, r); }
          v.forEach((n, i) => { r.loc[i] += n; });
          r.chars.push({ name: c.char, qty: v.reduce((a, b) => a + b, 0) });
        }
      }
      return [...by.values()].map((r) => {
        const l = L.get(r.id), n = N.get(r.id), total = r.loc.reduce((a, b) => a + b, 0), logq = P.get(r.id) || 0;
        return { id: r.id, name: n ? n.name : null, q: n && n.q != null ? Number(n.q) : null, total: total, bags: r.loc[0], bank: r.loc[1], mail: r.loc[2], ah: r.loc[3], eq: r.loc[4],
          log: logq, missing: Math.max(0, total - logq), price: l ? l.min : null, worth: l && l.min ? l.min * total : null, chars: r.chars };
      });
    },
  });

  dash.calc("holdings_chars", {
    title: "Characters",
    description: "Per character from the game file: gold, number of items and what they are worth at today's lowest prices.",
    inputs: ["holdings_tradeable", "latest"],
    fn: (saved, latest) => {
      const L = new Map(latest.map((r) => [r.id, r]));
      return saved.map((c) => {
        const items = typeof c.items === "string" ? JSON.parse(c.items) : c.items || {};
        let units = 0, worth = 0, kinds = 0;
        for (const [k, v] of Object.entries(items)) { const q = v.reduce((a, b) => a + b, 0), l = L.get(Number(k)); units += q; kinds++; if (l && l.min) worth += l.min * q; }
        return { char: c.char, cls: c.cls, money: c.money || 0, units: units, kinds: kinds, worth: worth, at: c.at || null };
      }).sort((a, b) => (b.worth + b.money) - (a.worth + a.money));
    },
  });

  dash.calc("flip_view", {
    title: "Flip scanner",
    description: "A flip is a few units listed well below the price most units sit at. Most units at is the unit-weighted median listing price. Cheap units are those at 80% of it or less; they must be at most 30% of all units, the item must sell 1+ a day and the cheap units within about 7 days, and the cheap units must cost at most 90% of the normal price (the median of the hourly lowest prices over 7 days), with a resale price at most 1.5x normal. Gear sold in several versions is left out, since its price gaps are between versions. Buy the cheap units, resell at the first price above them, after the 5% auction cut, 10%+ return. Uses your own AH scan when it is newer than the collector's snapshot (it sees every price level), otherwise the snapshot median and the saved price ladder.",
    inputs: ["latest", "trends", "ladder_view", "variants"],
    fn: (latest, trends, ladders, variants) => {
      const CUT = 0.8, Lm = new Map(ladders.map((r) => [r.id, r.lv])), T = new Map(trends.map((t) => [t.id, t]));
      const vc = new Map();   // gear sold in several versions: the price gaps are between versions, not bargains
      for (const v of variants) { const id = Number(v.id); if (!vc.has(id)) vc.set(id, new Set()); vc.get(id).add(v.b); }
      const out = [];
      for (const L of latest) {
        if (!(L.min > 0) || !(L.qty > 0) || (vc.get(L.id) || new Set()).size >= 2) continue;
        let wall, units = 0, cost = 0, after = null;
        if (L.src === "scan") {
          const s = L.scan;
          if (!s || s[5] == null) continue;          // scans from before addon v0.4.3 lack the bulk price
          wall = s[5]; units = s[6]; cost = s[7]; after = s[8];
        } else {
          const lv = Lm.get(L.id);
          wall = L.med;
          if (!lv || !(wall > 0)) continue;
          for (const [p, q] of lv) { if (p <= wall * CUT) { units += q; cost += p * q; } else { after = p; break; } }
          if (after == null) continue;               // the saved ladder (10 cheapest levels) ends before the cheap units do: the resale price is unknown
        }
        if (!(wall > 0) || !(units > 0) || units > L.qty * 0.3) continue;
        const t = T.get(L.id) || {}, sold = t.sold_day;
        if (sold == null || sold < 1 || units > sold * 7) continue;
        const avg = cost / units, ref = Math.min(after, wall), normal = t.avg7;
        // the cheap units must be cheap against the item's normal price too (if the lowest price is usually this low, it is the real price),
        // and the resale price must not be a spike
        if (!normal || avg > normal * 0.9 || ref > normal * 1.5) continue;
        const profit = Math.round(ref * 0.95 - avg);
        if (profit <= 0 || profit / avg < 0.1) continue;
        out.push({ id: L.id, q: L.q, name: L.name, min: L.min, wall: wall, cost: Math.round(avg), ref: ref, units: units, profit: profit, roi: profit / avg, total: profit * units,
          share: units / L.qty, normal: normal, n: L.n, sold_day: sold, src: L.src });
      }
      return out.sort((a, b) => b.total - a.total).slice(0, 300);
    },
  });

  dash.calc("writ_view", {
    title: "Craftsman's Writ tracker",
    description: "Every item that has a Craftsman's Writ: what the item and the writ cost on the auction house, and what the item costs to craft.",
    inputs: ["iteminfo", "latest", "recipe_margins", "trends", "names"],
    fn: (info, latest, margins, trends, names) => {
      const L = new Map(latest.map((r) => [r.id, r])), T = new Map(trends.map((t) => [t.id, t])), N = new Map(names.map((r) => [r.id, r.name]));
      const craft = new Map();
      for (const m of margins) if (m.cost != null && (!craft.has(m.out) || m.cost < craft.get(m.out).cost)) craft.set(m.out, { cost: m.cost, p: m.p });
      return info.filter((r) => r.writ_id != null).map((r) => {
        const it = L.get(r.id), w = L.get(r.writ_id), cr = craft.get(r.id);
        return {
          id: r.id, name: N.get(r.id) || (it && it.name) || "Item " + r.id, price: it ? it.min : null, n: it ? it.n : 0,
          writ_id: r.writ_id, writ_price: w ? w.min : null, writ_n: w ? w.n : 0,
          craft_cost: cr ? cr.cost : null, craft_p: cr ? cr.p : "", sold_day: T.has(r.id) ? T.get(r.id).sold_day : null, writ_sold: T.has(r.writ_id) ? T.get(r.writ_id).sold_day : null,
        };
      });
    },
  });

  dash.calc("runs_view", {
    title: "Collector runs",
    description: "Every run of the collector, newest first.",
    inputs: ["runs"],
    fn: (runs) => runs.map((r, i) => ({ key: r.run + "|" + i, t: Date.parse(r.run), run: r.run, result: r.result, snap: r.snap, snap_t: r.snap ? Date.parse(r.snap) : null, items: r.items, listings: r.listings, seconds: r.seconds, note: r.note }))
      .sort((a, b) => b.t - a.t),
  });

  dash.calc("runs_summary", {
    title: "Run summary",
    description: "When the collector last ran and when Blizzard's prices last changed.",
    inputs: ["runs_view", "snaps"],
    fn: (runs, snaps) => [{
      last_run: runs.length ? runs[0].t : null,
      last_data: snaps.length ? snaps[snaps.length - 1].t : null,
      runs: runs.length,
      failed: runs.filter((r) => r.result === "failed").length,
      snapshots: snaps.length,
    }],
  });


  dash.calc("iteminfo", {
    title: "Item info for hover bubbles",
    description: "Professions that use or make each item (from the profession data) and the Craftsman's Writ item linked to it, found by name.",
    inputs: ["names", "profs", "latest"],
    fn: (names, profs, latest) => {
      const P = new Map(profs.map((r) => [Number(r.id), r]));
      const price = new Map(latest.map((r) => [r.id, r.min]));
      const prefix = "Craftsman's Writ: ";
      const byName = new Map();
      for (const n of names) if (!byName.has(n.name)) byName.set(n.name, n.id);
      const W = new Map();
      for (const n of names) {
        if (!n.name.startsWith(prefix)) continue;
        const target = byName.get(n.name.slice(prefix.length));
        if (target != null) W.set(target, { id: n.id, name: n.name });
      }
      const ids = new Set([...P.keys(), ...W.keys()]);
      return [...ids].map((id) => {
        const p = P.get(id), w = W.get(id);
        return { id: id, uses: p && p.uses ? p.uses : "", makes: p && p.makes ? p.makes : "", writ_id: w ? w.id : null, writ_name: w ? w.name : "", writ_min: w && price.has(w.id) ? price.get(w.id) : null };
      });
    },
  });

  dash.calc("scanner", {
    title: "All items",
    description: "Every item with listings: price, vendor value, how far the price is from vendor value, and trend signals.",
    inputs: ["latest", "trends", "iteminfo", "ladder_view"],
    fn: (latest, trends, info, ladders) => {
      const LD = new Map(ladders.map((r) => [r.id, r.lv]));
      const T = new Map(trends.map((r) => [r.id, r]));
      const I = new Map(info.map((r) => [r.id, r]));
      return latest.map((L) => {
        const t = T.get(L.id) || {};
        const v = L.vendor != null && L.vendor > 0 ? L.vendor : null;
        const lv = LD.get(L.id);
        let uu = null, up = null, uc = false;
        if (v && lv && lv.length) { uu = 0; up = 0; for (const [pr, q] of lv) { if (pr < v) { uu += q; up += (v - pr) * q; } else break; } uc = lv[lv.length - 1][0] < v; }
        return {
          under_units: uu, under_profit: up, under_capped: uc,
          id: L.id, q: L.q, name: L.name, min: L.min, med: L.med, n: L.n, qty: L.qty, vendor: v,
          vs_vendor: v ? (L.min - v) / v : null,
          floor_profit: v ? v - L.min : null,
          chg_prev: t.chg_prev == null ? null : t.chg_prev, chg24: t.chg24 == null ? null : t.chg24,
          dev7: t.dev7 == null ? null : t.dev7, supply24: t.supply24 == null ? null : t.supply24,
          sold_day: t.sold_day == null ? null : t.sold_day,
          uses: (I.get(L.id) || {}).uses || "", makes: (I.get(L.id) || {}).makes || "", writ: I.has(L.id) && I.get(L.id).writ_id != null,
        };
      });
    },
  });

  // Seasonal fish: Summer Bass bites from about 20 June to 21 September, Winter Squid the rest of the year
  const summerNow = (d) => { const m = d.getMonth() + 1, day = d.getDate(); return (m > 6 && m < 9) || (m === 6 && day >= 20) || (m === 9 && day <= 21); };
  const inSeason = (s, d) => !s || (s === "summer" ? summerNow(d) : !summerNow(d));

  dash.calc("fish_view", {
    title: "Fish",
    description: "Where each fish used in the food list is caught and the Fishing skill needed (to cast, and to never lose a catch), with today's lowest price.",
    inputs: ["fish", "food", "latest"],
    fn: (fish, food, latest) => {
      const P = new Map(latest.map((r) => [r.id, r])), now = new Date();
      return fish.map((f) => {
        const used = food.filter((r) => (typeof r.r === "string" ? JSON.parse(r.r) : r.r).some((x) => x[0] === f.id));
        const p = P.get(f.id);
        return Object.assign({}, f, { used: [...new Set(used.map((r) => r.name))].join(", "), min: p ? p.min : null, n: p ? p.n : null, on: inSeason(f.season, now) });
      });
    },
  });

  // ---------- Blackrock Capital: the joint fund run on one character (Legacy.lua fund) ----------
  // positions: what the fund character holds (soulbound left out) plus everything it has traded, at today's lowest price
  dash.calc("fund_pos", {
    title: "Fund positions",
    description: "Items the fund character has bought, sold or made: units held, what it paid and received, worth at today's lowest price after the 5% cut. Items it had from the start are left out.",
    inputs: ["fund_saved", "fund_hold", "latest", "ledger_fund", "gamedb", "deposits_fund"],
    fn: (fund, hold, latest, ledger, gdb, deps) => {
      const meta = fund.find((r) => r.kind === "meta"); if (!meta) return [];
      // only items the fund traded or made count (user 2026-12-07): what the character had from the start (starter food, hearthstone) is left out
      const made = new Set();
      for (const e of Object.values((gdb[0] && gdb[0].events) || {})) if (e && e.char === meta.char && (e.kind === "craft_made" || e.kind === "de_made") && e.id != null) made.add(Number(e.id));
      const P = new Map(latest.map((r) => [r.id, r.min])), M = new Map();
      const get = (id) => { if (!M.has(id)) M.set(id, { id: id, qty: 0, bought: 0, cost: 0, sold: 0, received: 0, dep: 0, risk: 0 }); return M.get(id); };
      const c = hold.find((h) => h.char === meta.char);
      if (c) for (const [k, v] of Object.entries(c.items || {})) { const n = v.slice(0, 4).reduce((a, x) => a + (Number(x) || 0), 0); if (n > 0) get(Number(k)).qty += n; }
      for (const r of ledger) {
        if (r.char !== meta.char) continue;
        const x = get(Number(r.item_id));
        if (r.how === "bought" || r.how === "buyback") { x.bought += r.qty; x.cost += r.unit * r.qty; }
        else if (r.how === "sold" || r.how === "vendored") { x.sold += r.qty; x.received += r.unit * r.qty; if (r.how === "sold") x.ah = true; }
      }
      // deposits: lost on expired/cancelled listings (a cost), and on the AH now (lost if they don't sell)
      for (const d of deps) { if (d.dep == null) continue; const x = get(Number(d.item_id)); if (d.kind === "lost") x.dep += d.dep; else x.risk += d.dep; }
      return [...M.values()].filter((x) => x.bought || x.ah || x.dep || made.has(x.id)).map((x) => {   // vendoring the starter food doesn't bring it back
        const low = P.has(x.id) ? P.get(x.id) : null, worth = low == null ? 0 : Math.round(low * 0.95) * x.qty;
        // realized / unrealized (user 2026-12-13): the units still held keep their avg buy cost (held units beyond what was bought are free);
        // realized = received − cost of every unit no longer held (sold, vendored or used up) − deposits lost; unrealized = worth − cost of the units held
        const avg = x.bought ? Math.round(x.cost / x.bought) : null, heldCost = x.bought ? Math.round((x.cost * Math.min(x.qty, x.bought)) / x.bought) : 0;
        const realized = x.received - (x.cost - heldCost) - x.dep, unrealized = x.qty > 0 ? worth - heldCost : 0;
        return Object.assign(x, { low: low, worth: worth, avg: avg, heldCost: heldCost, realized: realized, unrealized: unrealized, profit: realized + unrealized });
      }).sort((a, b) => b.worth - a.worth || b.cost - a.cost);
    },
  });
  // one row: gold, items, fund value (gold + items after the cut), paid in, result and multiple
  // where the fund's gold went (user 2026-12-08): paid in, sales, deposits, purchases → gold now; "Other" is whatever the
  // addon doesn't see (mail postage, deposits it couldn't price), so the table always adds up to the gold now
  dash.calc("fund_cash", {
    title: "Fund cash flow",
    inputs: ["fund_saved", "gamedb", "fund_sum"],
    fn: (fund, g, sum) => {
      const meta = fund.find((r) => r.kind === "meta"), S = sum[0], db = g[0]; if (!meta || !S || !db || !db.events) return [];
      const ev = Object.values(db.events).filter((e) => e && e.char === meta.char);
      const n = (v) => Number(v) || 0, rows = [], add = (key, label, v, tip, est) => rows.push({ id: key, label: label, v: Math.round(v), tip: tip, est: !!est });
      const rate = new Map(); for (const e of ev) if (e.kind === "sell" && n(e.deposit) > 0 && n(e.qty) > 0) rate.set(Number(e.id), n(e.deposit) / n(e.qty));
      let sold = 0, depBack = 0, vend = 0, bought = 0, back = 0, depPaid = 0, depEst = 0, depUnk = 0, nb = 0, ns = 0;
      for (const e of ev) {
        if (e.kind === "sell") { sold += n(e.total) - n(e.cut); depBack += n(e.deposit); ns++; }
        else if (e.kind === "buy") { bought += n(e.total); nb++; }
        else if (e.kind === "vendor") vend += n(e.total) || n(e.unit) * n(e.qty);
        else if (e.kind === "buyback") back += n(e.total) || n(e.unit) * n(e.qty);
        else if (e.kind === "post") {
          if (n(e.deposit) > 0) depPaid += n(e.deposit);
          else if (rate.has(Number(e.id))) { const d = rate.get(Number(e.id)) * n(e.qty); depPaid += d; depEst += d; }
          else depUnk += n(e.qty);
        }
      }
      const paidIn = fund.filter((r) => r.kind === "inv").reduce((a, r) => a + r.paid, 0);
      add("in", "Paid in by investors", paidIn, "Everything the investors paid in");
      add("sold", "Received from sales", sold, ns + " sale(s), after the 5% cut");
      if (depBack) add("depback", "Deposits back with sales", depBack, "A listing's deposit comes back when it sells");
      if (vend) add("vend", "Sold to vendors", vend, "Vendor sales (no cut)");
      add("bought", "Bought items", -bought, nb + " purchase(s): investors' money first, then reinvested sales");
      if (back) add("back", "Bought back from vendors", -back, "Vendor buybacks");
      add("dep", "Deposits paid on postings", -depPaid, depEst ? "Includes " + Math.round(depEst) + "c estimated from sale mails (postings before addon v0.5.8)" : "From the postings (addon v0.5.8)", depEst > 0);
      const c = db.chars && db.chars[meta.char];
      if (c && n(c.mailMoney)) add("mail", "Still in the mailbox", -n(c.mailMoney), "Gold from sales that has not been taken out of the mailbox yet");
      const known = rows.reduce((a, r) => a + r.v, 0), other = S.gold - known;
      if (Math.abs(other) >= 1) add("other", "Other", other, "Gold the addon doesn't see: mail postage, deposits it couldn't price" + (depUnk ? " (" + depUnk + " unit(s) posted with no known deposit)" : "") + ", or gold moved by mail");
      // how much of what was bought came from sales rather than from investors
      const reinvested = Math.max(0, bought - paidIn);
      return rows.map((r) => Object.assign(r, { gold: S.gold, reinvested: reinvested }));
    },
  });

  // ---------- gold check: do the recorded trades add up? (user 2027-01-01) ----------
  // Your characters together, per day with a gold reading: how much your gold changed, and how much of that the recorded trades explain.
  // Gold mailed between your own characters cancels out. The rest is quests, loot, repairs, training and anything not recorded.
  dash.calc("gold_days", {
    title: "Gold against recorded trades, per day",
    inputs: ["gamedb", "fund_saved"],
    fn: (g, fund) => {
      const db = g[0]; if (!db) return [];
      const meta = fund.find((r) => r.kind === "meta"), FC = meta ? meta.char : null, n = (v) => Number(v) || 0;
      const day = (t) => { const d = new Date(t * 1000); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
      const log = LUA.entries(db.moneyLog).map(([d, m]) => [String(d), new Map(LUA.entries(m))]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const flow = { sell: (e) => n(e.total) - n(e.cut) + n(e.deposit), buy: (e) => -n(e.total), vendor: (e) => n(e.total) || n(e.unit) * n(e.qty), buyback: (e) => -(n(e.total) || n(e.unit) * n(e.qty)), post: (e) => -n(e.deposit) };
      const ev = Object.values(db.events || {}).filter((e) => e && flow[e.kind] && e.char !== FC).map((e) => ({ char: e.char, day: day(n(e.t)), v: flow[e.kind](e) }));
      const byDay = new Map(log.map(([d]) => [d, { id: d, date: d, change: 0, trades: 0, seen: 0 }]));
      for (const [char, c] of LUA.entries(db.chars)) {
        if (char === FC) continue;
        const mine = log.filter(([, m]) => m.has(char)); if (!mine.length) continue;
        byDay.get(mine[0][0]).seen += n(mine[0][1].get(char));   // gold it already had when first seen
        for (let i = 1; i < mine.length; i++) {
          const r = byDay.get(mine[i][0]);
          r.change += n(mine[i][1].get(char)) - n(mine[i - 1][1].get(char));
          for (const e of ev) if (e.char === char && e.day > mine[i - 1][0] && e.day <= mine[i][0]) r.trades += e.v;
          if (i === mine.length - 1) r.trades -= n(c.mailMoney);   // sold, but the gold is still in the mailbox
        }
      }
      return [...byDay.values()].map((r) => Object.assign(r, { other: r.change - r.trades }));
    },
  });
  // Every unit posted must end up sold, returned or still listed. More = a trade counted twice (or posted without the addon), fewer = one never recorded.
  dash.calc("listing_check", {
    title: "Listings that don't add up",
    inputs: ["gamedb", "names", "fund_saved"],
    fn: (g, names, fund) => {
      const db = g[0]; if (!db || !db.events) return [];
      const meta = fund.find((r) => r.kind === "meta"), FC = meta ? meta.char : null, n = (v) => Number(v) || 0;
      const byName = new Map(names.map((r) => [String(r.name).toLowerCase(), Number(r.id)])), nm = new Map(names.map((r) => [Number(r.id), r.name]));
      const m = new Map(), DONE = 49 * 3600;   // s: the longest auction (48 h) plus the hour its mail may take
      for (const e of Object.values(db.events)) {
        if (!e || !["post", "sell", "expired", "cancelled"].includes(e.kind)) continue;
        const id = e.id != null ? Number(e.id) : byName.get(String(e.name || "").toLowerCase()), key = e.char + "|" + (id == null ? e.name : id);
        const r = m.get(key) || { key: key, id: id == null ? null : id, item: (id != null && nm.get(id)) || e.name || "Item " + id, char: e.char, fund: e.char === FC, posted: 0, postedV: 0, sold: 0, soldV: 0, back: 0, listed: 0, open: 0, last: 0, sales: [] };
        const q = n(e.qty) || 1, c = db.chars && db.chars[e.char], mailAt = n(c && c.at && c.at.mail);
        if (e.kind === "post") { r.posted += q; r.postedV += q * n(e.unit); if (mailAt < n(e.t) + DONE) r.open += q; }
        else if (e.kind === "sell") { r.sold += q; r.soldV += n(e.total) - n(e.cut); r.sales.push([n(e.t), q + "|" + n(e.total)]); }
        else r.back += q;
        r.last = Math.max(r.last, n(e.t));
        m.set(key, r);
      }
      for (const [char, c] of LUA.entries(db.chars)) for (const [, a] of LUA.entries(c && c.auctionList)) { const r = a && m.get(char + "|" + Number(a.id)); if (r) r.listed += n(a.qty) || 1; }
      const out = [];
      for (const r of m.values()) {
        let diff = r.posted - r.sold - r.back - r.listed;
        if (diff > 0) diff = Math.max(0, diff - Math.max(0, r.open - r.listed));   // may still be sold with the gold on its way
        if (!diff) continue;
        const s = r.sales.sort((a, b) => a[0] - b[0]), twin = s.some((x, i) => s.slice(0, i).some((y) => y[1] === x[1] && x[0] - y[0] <= 900));
        const each = diff > 0 ? (r.postedV / r.posted) * 0.95 : r.sold ? r.soldV / r.sold : 0;
        out.push({ key: r.key, id: r.id, item: r.item, char: r.char, fund: r.fund, posted: r.posted, sold: r.sold, back: r.back, listed: r.listed, diff: -diff, value: Math.round(-diff * each), last: r.last * 1000,
          why: diff > 0 ? "Sale or return not recorded" : twin ? "Maybe counted twice" : "Posted without the addon" });
      }
      return out.sort((a, b) => b.last - a.last);
    },
  });
  // One row per check. warn = something from the last 14 days needs a look.
  dash.calc("gold_check", {
    title: "Gold check",
    inputs: ["gamedb", "gold_days", "listing_check", "ledger_all_chars", "fund_cash", "fund_saved"],
    fn: (g, days, lists, ledger, cash, fund) => {
      const db = g[0]; if (!db) return [];
      const DAYS = 14, BIG = 500000, SMALL = 100, n = (v) => Number(v) || 0, out = [];   // BIG 50g: more than a day's quests and repairs; SMALL 1s: mail postage
      const since = Date.now() - DAYS * 864e5, meta = fund.find((r) => r.kind === "meta");
      if (meta && cash.length) {
        const gold = cash[0].gold, other = (cash.find((r) => r.id === "other") || { v: 0 }).v;
        out.push({ id: "fund", label: meta.name, unit: "gold", want: gold - other, have: gold, diff: other, warn: Math.abs(other) >= SMALL });
      }
      if (days.length) {
        const r = days.filter((d) => new Date(d.date + "T23:59:59") >= since), big = r.filter((d) => Math.abs(d.other) >= BIG), sum = (k) => r.reduce((a, d) => a + d[k], 0);
        out.push({ id: "own", label: "Your gold, last " + DAYS + " days", unit: "gold", want: sum("trades"), have: sum("change"), diff: sum("other"), warn: big.length > 0, days: big.map((d) => d.date) });
      }
      // every trade in the game file must be in the page's totals
      const T = Object.values(db.events || {}).filter((e) => e && ["buy", "sell", "vendor", "buyback"].includes(e.kind)), L = ledger.filter((r) => r.src !== "legacy");
      const inFile = T.reduce((a, e) => a + (n(e.total) || n(e.unit) * n(e.qty)) - (e.kind === "sell" ? n(e.cut) : 0), 0), onPage = Math.round(L.reduce((a, r) => a + r.unit * r.qty, 0));
      out.push({ id: "page", label: "Trades on this page", unit: "n", want: T.length, have: L.length, diff: L.length - T.length, value: onPage - inFile, warn: L.length !== T.length || Math.abs(onPage - inFile) >= SMALL, repeats: n(db.repeats) });
      const recent = lists.filter((r) => r.last >= since);
      out.push({ id: "lists", label: "Listings, last " + DAYS + " days", unit: "items", diff: recent.length, warn: recent.length > 0 });
      return out;
    },
  });

  dash.calc("fund_sum", {
    title: "Fund value",
    inputs: ["fund_saved", "fund_hold", "fund_pos"],
    fn: (fund, hold, pos) => {
      const meta = fund.find((r) => r.kind === "meta"); if (!meta) return [];
      const c = hold.find((h) => h.char === meta.char), gold = c ? Number(c.money) || 0 : 0;
      const items = pos.reduce((a, p) => a + p.worth, 0), paid = fund.filter((r) => r.kind === "inv").reduce((a, r) => a + r.paid, 0), nav = gold + items;
      // management fee: a share of the profit, only when there is profit; investors own what is left
      const profit = nav - paid, fee = profit > 0 ? Math.round(profit * meta.fee) : 0, net = nav - fee;
      return [{ id: "fund", name: meta.name, char: meta.char, start: meta.start, seen: !!c, at: c ? c.at : null, gold: gold, items: items, nav: nav, paid: paid,
        result: profit, multiple: paid ? nav / paid : null, feeRate: meta.fee, fee: fee, net: net, netResult: net - paid, netMultiple: paid ? net / paid : null,
        cost: pos.reduce((a, p) => a + p.cost, 0), received: pos.reduce((a, p) => a + p.received, 0),
        // the fund's gold already shows deposits paid; these say how much of that is gone for good and how much is riding on listings now
        depLost: pos.reduce((a, p) => a + (p.dep || 0), 0), depRisk: pos.reduce((a, p) => a + (p.risk || 0), 0) }];
    },
  });
  // investors: share of the fund = what they paid in / everything paid in (everyone pays in before the fund buys anything: user 2026-12-07)
  dash.calc("fund_inv", {
    title: "Investors",
    inputs: ["fund_saved", "fund_sum"],
    fn: (fund, sum) => {
      const S = sum[0]; if (!S) return [];
      // one row per investor: several deposits by the same name (Legacy.lua, one line per deposit with its own date) are added up; date = the first deposit
      const by = new Map();
      for (const r of fund.filter((r) => r.kind === "inv")) {
        const x = by.get(r.name);
        if (!x) by.set(r.name, { id: r.id, name: r.name, date: r.date, paid: r.paid, n: 1 });
        else { x.paid += r.paid; x.n++; if (r.date && (!x.date || r.date < x.date)) x.date = r.date; }
      }
      return [...by.values()].map((r) => {
        const share = S.paid ? r.paid / S.paid : 0, value = Math.round(share * S.net);   // after the management fee
        return { id: r.id, name: r.name, date: r.date, deposits: r.n, paid: r.paid, share: share, value: value, gain: value - r.paid };
      });
    },
  });

  dash.calc("camp_view", {
    title: "Campsite stations",
    description: "Every camp station per profession and tier: skill, where its blueprint comes from, what it is made of (Blizzard's recipe), the reagents at today's lowest prices, the station's own lowest price, the margin after the 5% cut, and its effect.",
    inputs: ["camp", "latest"],
    fn: (camp, latest) => {
      const P = new Map(latest.map((r) => [r.id, r.min]));
      return camp.map((r) => {
        const rg = (typeof r.r === "string" ? JSON.parse(r.r) : r.r).map(([id, q, nm]) => ({ id: id, q: q, name: nm || "Item " + id, min: P.has(id) ? P.get(id) : null }));
        const missing = rg.filter((x) => x.min == null);
        const cost = rg.length && !missing.length ? rg.reduce((a, x) => a + x.min * x.q, 0) : null;
        const price = r.id != null && P.has(r.id) ? P.get(r.id) : null;
        return Object.assign({}, r, { rg: rg, missing: missing.map((x) => x.name), cost: cost, price: price, margin: price != null && cost != null ? Math.round(price * 0.95) - cost : null });
      });
    },
  });

  dash.calc("food_view", {
    title: "Food buffs",
    description: "Each food with its buff and Cooking skill, what it is made of (Blizzard's recipe), the reagents' lowest prices, the food's lowest price, the margin after the 5% cut, and where its fish is caught.",
    inputs: ["food", "fish_view", "latest"],
    fn: (food, fish, latest) => {
      const P = new Map(latest.map((r) => [r.id, r.min])), F = new Map(fish.map((f) => [f.id, f]));
      return food.map((r) => {
        const rg = (typeof r.r === "string" ? JSON.parse(r.r) : r.r).map(([id, q, nm]) => ({ id: id, q: q, name: nm || "Item " + id, min: P.has(id) ? P.get(id) : null }));
        const missing = rg.filter((x) => x.min == null);
        const cost = rg.length && !missing.length ? rg.reduce((a, x) => a + x.min * x.q, 0) : null;
        const price = r.id != null && P.has(r.id) ? P.get(r.id) : null;
        const fx = rg.map((x) => F.get(x.id)).filter(Boolean)[0] || null;
        return { k: r.k, id: r.id, name: r.name, stat: r.stat, val: r.val, buff: r.buff, cook: r.cook, rg: rg, missing: missing.map((x) => x.name), cost: cost,
          price: price, margin: price != null && cost != null ? Math.round(price * 0.95) - cost : null, fish: fx };
      });
    },
  });
})();
