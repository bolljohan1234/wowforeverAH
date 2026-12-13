// Fund report for Blackrock Capital: the joint fund run on one character (Legacy.lua fund), filled from the game file and Blizzard's prices.
// Page 1 "Realized gains" (user 2026-12-13: lead with realized gains for the investors): realized profit as the headline, closed trades per category with
//   winners first and losses kept in red, then what is still held (unrealized, fund value, investors' result) smaller underneath.
// Page 2 "The CIO's results": the fund's value as a multiple of the gold paid in (1.0x = money back), Week 1 = the fund's start, then one point every Monday 00:00;
//   the last point is now (the report goes out on Fridays).
//   Fund value at a time T = the fund character's gold then (daily gold log) + what it held then at the lowest price then, after the 5% cut.
//   The last point uses the game's current gold and holdings and today's prices (the same numbers as the Blackrock Capital tab).
// Page 3 "Portfolio": share of the fund by gold and item category (Blizzard class – subclass), investors' shares, positions per category. Investor values are after the management fee
//   (a share of the profit, only when there is profit).
(function () {
  const $ = (id) => document.getElementById(id);
  const D = (id) => dash.data(id);
  const rows = (id) => (D(id).status === "ok" ? D(id).data : []);
  const LS = { get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } } };

  const gsc = (c) => {
    c = Math.round(c || 0);
    const neg = c < 0; c = Math.abs(c);
    const g = Math.floor(c / 10000), s = Math.floor((c % 10000) / 100), k = c % 100, p = [];
    if (g) p.push(g + "g"); if (s) p.push(s + "s"); if (k || !p.length) p.push(k + "c");
    return (neg ? "-" : "") + p.join(" ");
  };
  const sgsc = (c) => (c > 0 ? "+" : "") + gsc(c);
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (t) => { const d = new Date(t); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  const ymdhm = (t) => { const d = new Date(t); return ymd(t) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  const x2 = (m) => (m == null ? "—" : m.toFixed(2) + "x");
  const pct = (v) => (v * 100).toFixed(1) + "%";
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const PAL = ["#0b5bd3", "#0a1a33", "#6fa3ef", "#2f4a7a", "#a9c4ef", "#5b6b85", "#1d7be8", "#c9d3e3", "#d7e4f8"];   // IFK Göteborg: royal blue, navy and their tints

  // ---------- the editable texts of the slides (kept in this browser; new key since the report follows the fund, 2026-12-07) ----------
  const TEXT_DEFAULT = {
    brand: "Blackrock Capital", fund: "TITS I",
    kicker0: "REALIZED GAINS", title0: "Profit locked in",
    lead0: "Gold already made on items sold: after the 5% auction cut, item costs and lost deposits.",
    kicker: "TRACK RECORD", title: "The CIO’s results",
    lead: "Fund value as a multiple of the gold paid in. 1.0x = money back.",
    note: "Past performance is no guarantee of future returns.",
    kicker2: "PORTFOLIO", title2: "Where the money is",
    lead2: "Gold and items at today’s lowest price after the 5% cut, and who owns them.",
    foot: "In-game gold only. Returns are not guaranteed. Not affiliated with BlackRock, Inc. or Blizzard Entertainment.", page0: "5", page: "6", page2: "7",
  };
  // fund_text3 since the realized page came first (2026-12-13): the edited texts carry over from fund_text2, the page numbers start fresh
  const OLD = LS.get("fund_text2") || {}; delete OLD.page; delete OLD.page2;
  const TEXT = Object.assign({}, TEXT_DEFAULT, LS.get("fund_text3") || OLD);
  const ed = (key, tag, cls) => "<" + tag + (cls ? ' class="' + cls + '"' : "") + ' contenteditable="true" data-t="' + key + '" spellcheck="false">' + esc(TEXT[key]) + "</" + tag + ">";

  // ---------- the numbers ----------
  function compute() {
    const need = ["fund_saved", "fund_sum", "fund_pos", "fund_inv", "fund_gold", "ledger_fund", "hist", "snaps", "latest", "gamedb", "recipes", "names", "cats"].map(D);
    if (need.some((d) => d.status === "error")) return { err: "Could not load the data: " + (need.find((d) => d.status === "error").error || {}).message };
    if (need.some((d) => d.status !== "ok")) return null;
    const db = rows("gamedb")[0];
    if (!db) return { err: "Connect your game file above." };
    const meta = rows("fund_saved").find((r) => r.kind === "meta"), S = rows("fund_sum")[0];
    if (!meta || !S) return { err: "No fund in the game file yet: /reload in game once." };
    if (!S.paid) return { err: "No money paid in yet." };
    const F = meta.char, hist = rows("hist"), snaps = rows("snaps"), latest = rows("latest");
    const t0 = snaps.length ? snaps[0].t : Infinity;
    const toT = (date, time) => new Date(date + "T" + (time || "12:00") + ":00").getTime();

    // everything that changed what the fund character holds, oldest first (same second: out before in)
    const ev = [];
    for (const l of rows("ledger_fund")) ev.push({ t: toT(l.date, l.time), kind: l.how, id: l.item_id, q: l.qty, u: l.unit });
    const FLOW_OUT = { craft_use: 1, disenchant: 1, used: 1, traded: 1, guildbank: 1 }, FLOW_IN = { craft_made: 1, de_made: 1 };
    for (const e of Object.values(db.events || {})) {
      if (!e || e.char !== F || e.id == null || !(Number(e.qty) > 0)) continue;
      if (FLOW_OUT[e.kind] || FLOW_IN[e.kind]) ev.push({ t: Number(e.t) * 1000, kind: e.kind, id: Number(e.id), q: Number(e.qty), batch: e.craft != null ? String(e.craft) : null });
    }
    // crafts the old addon saved without their result: added when exactly one of Blizzard's recipes uses exactly those reagents
    const recipes = rows("recipes"), used = new Map(), made = new Set();
    for (const e of ev) {
      if (!e.batch) continue;
      if (FLOW_IN[e.kind]) made.add(e.batch);
      else if (e.kind === "craft_use") { const u = used.get(e.batch) || { t: 0, r: new Map() }; u.t = Math.max(u.t, e.t); u.r.set(e.id, (u.r.get(e.id) || 0) + e.q); used.set(e.batch, u); }
    }
    for (const [b, u] of used) {
      if (made.has(b)) continue;
      const hits = recipes.filter((rc) => {
        const r = typeof rc.r === "string" ? JSON.parse(rc.r) : rc.r || [];
        return r.length === u.r.size && r.every(([id, n]) => u.r.has(Number(id)) && u.r.get(Number(id)) % n === 0 && u.r.get(Number(id)) / n === u.r.get(Number(r[0][0])) / r[0][1]);
      });
      if (new Set(hits.map((h) => Number(h.out))).size !== 1) continue;
      const h = hits[0], r0 = (typeof h.r === "string" ? JSON.parse(h.r) : h.r)[0];
      ev.push({ t: u.t + 1, kind: "craft_made", id: Number(h.out), q: Math.max(1, Math.round(u.r.get(Number(r0[0])) / r0[1] * (Number(h.q) || 1))), batch: b });
    }
    const ORDER = { bought: 0, collected: 0, buyback: 0, sold: 1, vendored: 1, craft_use: 1, disenchant: 1, used: 1, traded: 1, guildbank: 1, craft_made: 2, de_made: 2 };
    ev.sort((a, b) => a.t - b.t || ORDER[a.kind] - ORDER[b.kind]);

    const byId = new Map(hist.map((r) => [r.id, r]));
    const priceAt = (id, T) => {
      const h = byId.get(id); if (!h) return null;
      let k = -1; for (let i = 0; i < snaps.length; i++) if (snaps[i].t <= T) k = i;
      for (let i = k; i >= 0; i--) if (h.m[i] != null) return h.m[i];
      return null;
    };
    const goldLog = rows("fund_gold");
    const goldAt = (T) => { const d = ymd(T); let g = null; for (const r of goldLog) if (r.date <= d) g = r.amount; return g; };
    const inv = rows("fund_inv").concat([]), invRaw = rows("fund_saved").filter((r) => r.kind === "inv");
    // every investor counts from the fund's start, whenever the gold arrived (user 2026-12-08): paid in is the full total at every point,
    // and gold an investor sends later is counted as already in the fund (pendingAt) so the value isn't understated before it arrives
    const paidAt = (T) => invRaw.reduce((a, r) => a + r.paid, 0);
    const pendingAt = (T) => invRaw.filter((r) => r.date && toT(r.date, "00:00") > T).reduce((a, r) => a + r.paid, 0);

    function stateAt(T, final) {
      if (final) return { T: T, paid: S.paid, gold: S.gold, items: S.items, nav: S.nav, mult: S.multiple, unpriced: 0 };
      const H = new Map(), batch = new Map();
      let cost = 0;
      const add = (id, q) => H.set(id, (H.get(id) || 0) + q);
      for (const e of ev) {
        if (e.t > T) break;
        if (e.kind === "bought" || e.kind === "collected" || e.kind === "buyback" || FLOW_IN[e.kind]) { add(e.id, e.q); if (e.kind === "bought") cost += e.q * e.u; }
        else add(e.id, -e.q);
      }
      let items = 0, unpriced = 0;
      for (const [id, q] of H) {
        if (q <= 0) continue;
        const p = T < t0 ? null : priceAt(id, T);
        if (p == null) { unpriced++; continue; }
        items += q * Math.round(p * 0.95);
      }
      const paid = paidAt(T), g0 = goldAt(T), gold = g0 == null ? null : g0 + pendingAt(T);
      if (gold == null) return { T: T, paid: paid, gold: null, items: items, nav: null, mult: null, unpriced: unpriced };
      return { T: T, paid: paid, gold: gold, items: items, nav: gold + items, mult: paid ? (gold + items) / paid : null, unpriced: unpriced };
    }

    const startT = meta.start ? toT(meta.start, "00:00") : Math.min(...invRaw.map((r) => toT(r.date || ymd(Date.now()), "00:00")));
    // weeks Monday 00:00 - Sunday 24:00, local time; the current week ends now
    const end = Date.now(), pts = [];
    // Week 1 = the fund's start (what was paid in, 1.00x), Week 2 = the next Monday 00:00, and so on; the last point is now (user 2026-12-07)
    const p0 = paidAt(startT);
    pts.push({ T: startT, from: startT, to: startT, label: "Week 1", paid: p0, gold: p0, items: 0, nav: p0, mult: p0 ? 1 : null, unpriced: 0, first: true });
    const mon = new Date(startT); mon.setHours(0, 0, 0, 0); mon.setDate(mon.getDate() + 7 - ((mon.getDay() + 6) % 7));
    for (let w = 2; mon.getTime() <= end; w++) { const T = mon.getTime(), r = stateAt(T - 1, false); r.from = r.to = T; r.label = "Week " + w; pts.push(r); mon.setDate(mon.getDate() + 7); }
    const rn = stateAt(end, true); rn.from = rn.to = end; rn.label = "Now"; rn.now = true; pts.push(rn);
    // positions are shown per category (Blizzard class – subclass), not per item (user 2026-12-07: the report is shared with the investors)
    const cm = new Map(rows("cats").map((r) => [r.id, r])), G = new Map();
    for (const p of rows("fund_pos")) {
      const c = cm.get(p.id), name = c ? (c.sub && c.sub !== c.cls ? c.cls + " – " + c.sub : c.cls) : "Other";
      if (!G.has(name)) G.set(name, { name: name, cost: 0, received: 0, worth: 0, realized: 0, unrealized: 0, sold: 0, costSold: 0, dep: 0 });
      const g = G.get(name); g.cost += p.cost; g.received += p.received; g.worth += p.worth; g.realized += p.realized; g.unrealized += p.unrealized;
      g.sold += p.sold; g.costSold += p.cost - (p.heldCost || 0); g.dep += p.dep || 0;
    }
    const pos = [...G.values()].sort((a, b) => b.worth - a.worth || b.cost - a.cost);
    // closed trades: every category with units no longer held or deposits lost; winners first, losses kept (red) at the bottom
    const closed = pos.filter((p) => p.sold || p.costSold || p.dep).slice().sort((a, b) => b.realized - a.realized);
    const slices = [{ name: "Gold", v: S.gold }].concat(pos.filter((p) => p.worth > 0).map((p) => ({ name: p.name, v: p.worth })));
    return { meta: meta, S: S, pts: pts, start: startT, end: end, inv: inv, pos: pos, closed: closed, slices: slices, snap: snaps.length ? snaps[snaps.length - 1].t : null };
  }

  // ---------- page 1 chart: multiple per period ----------
  function chart(pts) {
    const W = 960, H = 300, L = 52, R = 16, T = 18, B = 54;
    const maxM = Math.max(2, ...pts.map((p) => p.mult || 0));
    const top = Math.ceil(maxM * 1.1 * 2) / 2;
    const y = (v) => T + (H - T - B) * (1 - v / top), n = pts.length, cw = (W - L - R) / n, x = (i) => L + cw * (i + 0.5);
    let s = '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Fund value as a multiple of the gold paid in, per week" font-family="Inter, Segoe UI, Arial, sans-serif">';
    const step = top <= 4 ? 1 : 2;
    for (let v = 0; v <= top + 1e-9; v += step / 2) {
      if (Math.abs(v - 1) < 1e-9) continue;
      s += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="#e1e8f2" stroke-width="1"/>';
      if (Number.isInteger(v / step) || v === 0) s += '<text x="' + (L - 10) + '" y="' + (y(v) + 4) + '" font-size="11" fill="#5b6b85" text-anchor="end">' + v.toFixed(1) + "x</text>";
    }
    s += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(1) + '" y2="' + y(1) + '" stroke="#94a3b8" stroke-width="1.3" stroke-dasharray="5 4"/>';
    s += '<text x="' + (L - 10) + '" y="' + (y(1) + 4) + '" font-size="11" fill="#5b6b85" text-anchor="end">1.0x</text>';
    const ok = pts.map((p, i) => (p.mult == null ? null : [x(i), y(p.mult)])).filter(Boolean);
    if (ok.length > 1) s += '<polyline points="' + ok.map((a) => a[0].toFixed(1) + "," + a[1].toFixed(1)).join(" ") + '" fill="none" stroke="#0b5bd3" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>';
    pts.forEach((p, i) => {
      s += '<text x="' + x(i) + '" y="' + (H - B + 24) + '" font-size="12" font-weight="600" fill="#0a1a33" text-anchor="middle">' + p.label + "</text>";
      s += '<text x="' + x(i) + '" y="' + (H - B + 40) + '" font-size="10" font-family="JetBrains Mono, monospace" fill="#5b6b85" text-anchor="middle">' + (p.now ? ymdhm(p.to).slice(5) : ymd(p.from).slice(5)) + "</text>";
      if (p.mult == null) return;
      const tip = p.first ? p.label + ": " + ymd(p.from) + " (start)\nMultiple 1.00x\nPaid in " + gsc(p.paid) : p.label + ": " + (p.now ? ymdhm(p.to) : ymd(p.from) + " 00:00") + "\nMultiple " + x2(p.mult) + "\nPaid in " + gsc(p.paid) + "\nGold " + gsc(p.gold) + "\nItems, after the 5% cut " + gsc(p.items) + (p.unpriced ? "\n" + p.unpriced + " item(s) without a price then" : "");
      const col = p.mult >= 1 ? "#16a34a" : "#dc2626";
      s += '<g><title>' + esc(tip) + '</title><circle cx="' + x(i) + '" cy="' + y(p.mult) + '" r="5" fill="#fff" stroke="#0b5bd3" stroke-width="2.4"/>';
      s += '<text x="' + x(i) + '" y="' + (y(p.mult) - 12) + '" font-size="13" font-weight="700" font-family="JetBrains Mono, monospace" fill="' + col + '" text-anchor="middle">' + x2(p.mult) + "</text></g>";
    });
    return s + "</svg>";
  }

  // ---------- page 2: donuts with a legend, positions table ----------
  function donut(items, label, centre) {
    const tot = items.reduce((a, d) => a + Math.max(0, d.v), 0);
    let list = items.filter((d) => d.v > 0).sort((a, b) => b.v - a.v);
    if (list.length > 7) { const rest = list.slice(6); list = list.slice(0, 6).concat([{ name: "Other (" + rest.length + ")", v: rest.reduce((a, d) => a + d.v, 0), tip: rest.map((d) => d.name).join(", ") }]); }
    const R = 80, r = 50, cx = 95, cy = 95;
    let s = '<svg class="donut" viewBox="0 0 190 190" role="img" aria-label="' + esc(label) + '">';
    if (!tot) s += '<circle cx="' + cx + '" cy="' + cy + '" r="' + (R + r) / 2 + '" fill="none" stroke="#e1e8f2" stroke-width="' + (R - r) + '"/>';
    else if (list.length === 1) s += '<g><title>' + esc(list[0].name + ": " + gsc(list[0].v) + " (100%)") + '</title><circle cx="' + cx + '" cy="' + cy + '" r="' + (R + r) / 2 + '" fill="none" stroke="' + PAL[0] + '" stroke-width="' + (R - r) + '"/></g>';
    else {
      let a0 = -Math.PI / 2;
      list.forEach((d, i) => {
        const a1 = a0 + 2 * Math.PI * d.v / tot, big = a1 - a0 > Math.PI ? 1 : 0, P = (rad, a) => (cx + rad * Math.cos(a)).toFixed(2) + " " + (cy + rad * Math.sin(a)).toFixed(2);
        s += '<path d="M' + P(R, a0) + " A" + R + " " + R + " 0 " + big + " 1 " + P(R, a1) + " L" + P(r, a1) + " A" + r + " " + r + " 0 " + big + " 0 " + P(r, a0) + 'Z" fill="' + PAL[i % PAL.length] + '" stroke="#fff" stroke-width="1.5"><title>' + esc(d.name + ": " + gsc(d.v) + " (" + pct(d.v / tot) + ")" + (d.tip ? "\n" + d.tip : "")) + "</title></path>";
        a0 = a1;
      });
    }
    s += '<text x="' + cx + '" y="' + (cy + 5) + '" font-size="11" font-weight="700" font-family="JetBrains Mono, monospace" fill="#0a1a33" text-anchor="middle">' + esc(centre) + "</text></svg>";
    const leg = '<ul class="legend">' + list.map((d, i) => '<li><i style="background:' + PAL[i % PAL.length] + '"></i><span>' + esc(d.name) + "</span><b>" + (tot ? pct(d.v / tot) : "—") + "</b></li>").join("") + "</ul>";
    return '<div class="donutbox"><div class="k">' + esc(label) + "</div>" + s + leg + "</div>";
  }
  function positionsTable(pos) {
    if (!pos.length) return '<p class="note">No items yet.</p>';
    const cls = (v) => (v > 0 ? "up" : v < 0 ? "down" : ""), sum = (f) => pos.reduce((a, p) => a + f(p), 0), rz = sum((p) => p.realized), ur = sum((p) => p.unrealized);
    const pl = (v) => (v ? '<td class="' + cls(v) + '">' + sgsc(v) + "</td>" : "<td>—</td>");
    return '<table class="ptab"><thead><tr><th>Category</th><th>Paid</th><th>Received</th><th>Worth</th><th title="Received − cost of the units no longer held − deposits lost">Realized</th><th title="Units held at today\'s lowest price after the 5% cut − their cost">Unrealized</th></tr></thead><tbody>' +
      pos.map((p) => "<tr><td>" + esc(p.name) + "</td><td>" + (p.cost ? gsc(p.cost) : "—") + "</td><td>" + (p.received ? gsc(p.received) : "—") + "</td><td>" + gsc(p.worth) + "</td>" + pl(p.realized) + (p.worth || p.unrealized ? pl(p.unrealized) : "<td>—</td>") + "</tr>").join("") +
      '<tr class="tot"><td>Total (' + pos.length + ")</td><td>" + gsc(sum((p) => p.cost)) + "</td><td>" + gsc(sum((p) => p.received)) + "</td><td>" + gsc(sum((p) => p.worth)) + "</td>" + pl(rz) + pl(ur) + "</tr></tbody></table>";
  }

  function closedTable(cl) {
    if (!cl.length) return '<p class="note">No closed trades yet.</p>';
    const cls = (v) => (v >= 0 ? "up" : "down"), sum = (f) => cl.reduce((a, p) => a + f(p), 0), rz = sum((p) => p.realized), cs = sum((p) => p.costSold);
    const mg = (r, c) => (c > 0 ? '<td class="' + cls(r) + '">' + (r > 0 ? "+" : "") + pct(r / c) + "</td>" : "<td>—</td>");
    return '<table class="ptab"><thead><tr><th>Category</th><th>Units sold</th><th>Received</th><th title="What the units no longer held cost the fund">Cost</th><th>Deposits lost</th><th>Realized</th><th title="Realized ÷ cost">Margin</th></tr></thead><tbody>' +
      cl.map((p) => "<tr><td>" + esc(p.name) + "</td><td>" + (p.sold || "—") + "</td><td>" + (p.received ? gsc(p.received) : "—") + "</td><td>" + (p.costSold ? gsc(p.costSold) : "—") + "</td><td>" + (p.dep ? gsc(p.dep) : "—") + '</td><td class="' + cls(p.realized) + '">' + sgsc(p.realized) + "</td>" + mg(p.realized, p.costSold) + "</tr>").join("") +
      '<tr class="tot"><td>Total (' + cl.length + ")</td><td>" + sum((p) => p.sold) + "</td><td>" + gsc(sum((p) => p.received)) + "</td><td>" + gsc(cs) + "</td><td>" + gsc(sum((p) => p.dep)) + '</td><td class="' + cls(rz) + '">' + sgsc(rz) + "</td>" + mg(rz, cs) + "</tr></tbody></table>";
  }

  // ---------- the slides ----------
  let last = null;
  function render() {
    const r = compute();
    const st = $("f-status");
    if (!r) { st.textContent = "Loading…"; return; }
    const off = !!r.err;
    ["f-download", "f-pdf"].forEach((k) => { $(k).disabled = off; });
    if (r.err) { st.textContent = r.err; if (!last) paint(null); return; }
    last = r;
    st.textContent = r.meta.char.replace(/-PvP$/, "") + " · from " + ymd(r.start) + " to " + ymdhm(r.end) + " · prices " + (r.snap ? ymdhm(r.snap) : "—");
    paint(r);
  }
  // logo in IFK Göteborg colours: white peak behind, blue-white striped peak in front (on the navy header band)
  const logo = '<svg width="30" height="22" viewBox="0 0 30 22" aria-hidden="true"><defs><clipPath id="bc-peak"><path d="M11 20 L20 6 L29 20 Z"/></clipPath></defs>' +
    '<path d="M1 20 L10 4 L19 20 Z" fill="#ffffff"/>' +
    '<g clip-path="url(#bc-peak)">' + [11, 14, 17, 20, 23, 26].map((x, i) => '<rect x="' + x + '" y="6" width="3" height="14" fill="' + (i % 2 ? "#ffffff" : "#0b5bd3") + '"/>').join("") + "</g>" +
    '<path d="M11 20 L20 6 L29 20 Z" fill="none" stroke="#0b5bd3" stroke-width="1"/><rect x="1" y="20.5" width="28" height="1.5" fill="#0b5bd3"/></svg>';
  const head = () => '<div class="top"><div class="brand">' + logo + ed("brand", "span") + "</div>" + ed("fund", "span", "fund") + "</div>";
  function paint(r) {
    const el = $("slides");
    if (document.activeElement && el.contains(document.activeElement)) return;   // don't redraw while you type
    let b0, b1, b2;
    if (r) {
      const S = r.S, cls = (v) => (v >= 0 ? "up" : "down");
      const rz = r.closed.reduce((a, p) => a + p.realized, 0), cs = r.closed.reduce((a, p) => a + p.costSold, 0), wins = r.closed.filter((p) => p.realized > 0).length;
      const ur = r.pos.reduce((a, p) => a + p.unrealized, 0);
      b0 = '<div class="hero"><div class="main"><div class="k">Realized profit</div><div class="big ' + cls(rz) + '">' + sgsc(rz) + "</div>" +
        '<div class="sm">Received ' + gsc(r.closed.reduce((a, p) => a + p.received, 0)) + " after the cut</div></div>" +
        '<div><div class="k">Return on cost</div><div class="mid ' + cls(rz) + '">' + (cs > 0 ? (rz > 0 ? "+" : "") + pct(rz / cs) : "—") + '</div><div class="sm">on ' + gsc(cs) + " closed</div></div>" +
        '<div><div class="k">Categories in profit</div><div class="mid">' + wins + " / " + r.closed.length + '</div><div class="sm">' + r.closed.reduce((a, p) => a + p.sold, 0) + " units sold</div></div></div>" +
        '<div class="k sub">Closed trades</div>' + closedTable(r.closed) +
        '<div class="k sub">Still held</div><div class="stats small">' +
        '<div title="Items still held at today’s lowest price after the 5% cut, minus their cost"><div class="k">Unrealized</div><div class="v ' + cls(ur) + '">' + sgsc(ur) + "</div></div>" +
        '<div title="Gold + items at today’s lowest price after the 5% cut"><div class="k">Fund value</div><div class="v">' + gsc(S.nav) + "</div></div>" +
        '<div title="Everything the investors paid in"><div class="k">Paid in</div><div class="v">' + gsc(S.paid) + "</div></div>" +
        '<div title="Fund value − management fee − paid in"><div class="k">Investors’ result</div><div class="v ' + cls(S.netResult) + '">' + sgsc(S.netResult) + " · " + x2(S.netMultiple) + "</div></div>" +
        "</div>";
      b1 = chart(r.pts) +
        '<div class="stats">' +
        '<div title="Everything the investors paid in"><div class="k">Paid in</div><div class="v">' + gsc(S.paid) + "</div></div>" +
        '<div title="Gold + items at today’s lowest price after the 5% cut"><div class="k">Fund value</div><div class="v">' + gsc(S.nav) + "</div></div>" +
        '<div title="' + pct(S.feeRate) + ' of the profit, only when there is profit"><div class="k">Management fee</div><div class="v">' + gsc(S.fee) + "</div></div>" +
        '<div title="Fund value − management fee − paid in"><div class="k">Investors’ result</div><div class="v ' + cls(S.netResult) + '">' + sgsc(S.netResult) + " · " + x2(S.netMultiple) + "</div></div>" +
        "</div>";
      b2 = '<div class="donuts">' + donut(r.slices, "Share of the fund", gsc(S.nav)) +
        donut(r.inv.map((i) => ({ name: i.name, v: i.value })), "Investors (after the fee)", r.inv.length + (r.inv.length === 1 ? " investor" : " investors")) + "</div>" +
        '<table class="ptab inv"><thead><tr><th>Investor</th><th>Paid in</th><th>Share</th><th>Value now</th><th>Gain</th></tr></thead><tbody>' +
        r.inv.map((i) => "<tr><td>" + esc(i.name) + "</td><td>" + gsc(i.paid) + "</td><td>" + pct(i.share) + "</td><td>" + gsc(i.value) + '</td><td class="' + cls(i.gain) + '">' + sgsc(i.gain) + "</td></tr>").join("") +
        (() => { const t = (f) => r.inv.reduce((a, i) => a + f(i), 0), g = t((i) => i.gain); return '<tr class="tot"><td>Total (' + r.inv.length + ")</td><td>" + gsc(t((i) => i.paid)) + "</td><td>" + pct(t((i) => i.share)) + "</td><td>" + gsc(t((i) => i.value)) + '</td><td class="' + cls(g) + '">' + sgsc(g) + "</td></tr>"; })() + "</tbody></table>" +
        '<div class="k sub">Positions</div>' + positionsTable(r.pos);
    } else { b0 = b1 = b2 = '<p class="note">No data yet.</p>'; }
    el.innerHTML =
      '<article class="slide" id="slide0">' + head() + ed("kicker0", "div", "kicker") + ed("title0", "h1") + ed("lead0", "p", "lead") + b0 +
      '<div class="foot">' + ed("foot", "span") + ed("page0", "span") + "</div></article>" +
      '<article class="slide" id="slide1">' + head() + ed("kicker", "div", "kicker") + ed("title", "h1") + ed("lead", "p", "lead") + b1 + ed("note", "p", "note") +
      '<div class="foot">' + ed("foot", "span") + ed("page", "span") + "</div></article>" +
      '<article class="slide" id="slide2">' + head() + ed("kicker2", "div", "kicker") + ed("title2", "h1") + ed("lead2", "p", "lead") + b2 +
      '<div class="foot">' + ed("foot", "span") + ed("page2", "span") + "</div></article>";
  }
  document.addEventListener("input", (e) => {
    const k = e.target && e.target.dataset ? e.target.dataset.t : null;
    if (!k) return;
    TEXT[k] = e.target.textContent; LS.set("fund_text3", TEXT);
    document.querySelectorAll('[data-t="' + k + '"]').forEach((n) => { if (n !== e.target) n.textContent = TEXT[k]; });   // brand, fund and foot appear on both pages
  });
  document.addEventListener("focusout", () => setTimeout(() => last && paint(last), 0));

  const fileName = (ext) => "CIO results " + ymd(Date.now()) + "." + ext;
  const save = (blob, name) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const cleanClone = (n) => { const c = n.cloneNode(true); c.querySelectorAll("[contenteditable]").forEach((x) => { x.removeAttribute("contenteditable"); x.removeAttribute("spellcheck"); x.removeAttribute("data-t"); }); return c; };

  // ---------- download: one HTML file with both pages and their styles, no scripts ----------
  async function download() {
    const css = await fetch("fund.css", { cache: "no-store" }).then((r) => r.text()).catch(() => "");
    const slideCss = css.slice(Math.max(0, css.indexOf("/* ---------- slide")));
    const html = "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>" + esc(TEXT.title + " · " + TEXT.brand) + "</title><style>body{margin:0;padding:16px;background:#3a3f47;}" + slideCss + "</style></head><body>" + cleanClone($("slides")).innerHTML + "</body></html>\n";
    save(new Blob([html], { type: "text/html" }), fileName("html"));
  }

  // ---------- download as PDF: each page drawn to an image (html2canvas) and placed on a landscape A4 page (jsPDF); libraries load on first use ----------
  const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Could not load " + src)); document.head.append(s); });
  async function downloadPdf() {
    const btn = $("f-pdf"), st = $("f-status"), was = st.textContent;
    btn.disabled = true; st.textContent = "Making the PDF…";
    try {
      if (!window.html2canvas) await loadScript("vendor/html2canvas.min.js");
      if (!window.jspdf) await loadScript("vendor/jspdf.umd.min.js");
      const pdf = new window.jspdf.jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
      const PW = pdf.internal.pageSize.getWidth(), PH = pdf.internal.pageSize.getHeight(), M = 24;
      const pages = [...document.querySelectorAll("#slides .slide")];
      for (let i = 0; i < pages.length; i++) {
        const host = document.createElement("div"); host.className = "pdfhost"; host.append(cleanClone(pages[i])); document.body.append(host);
        const cv = await window.html2canvas(host.firstChild, { scale: 2, backgroundColor: "#ffffff", logging: false });
        host.remove();
        const r = Math.min((PW - 2 * M) / cv.width, (PH - 2 * M) / cv.height), w = cv.width * r, h = cv.height * r;
        if (i) pdf.addPage();
        pdf.addImage(cv.toDataURL("image/jpeg", 0.92), "JPEG", (PW - w) / 2, M, w, h);
      }
      pdf.setProperties({ title: TEXT.title + " · " + TEXT.brand, subject: TEXT.fund });
      save(pdf.output("blob"), fileName("pdf"));
      st.textContent = was;
    } catch (e) { st.textContent = "PDF failed: " + (e && e.message ? e.message : e); }
    btn.disabled = false;
  }

  $("f-download").addEventListener("click", download);
  $("f-pdf").addEventListener("click", downloadPdf);
  dash.onData(() => setTimeout(render, 0));
  render();
})();
