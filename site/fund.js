// Fund report: "The CIO's results" slide, filled from your own trades (game file) and Blizzard's prices.
// Multiple at a time T = (what sales of bought units brought in after the 5% cut + bought units still held at the lowest price then, after the cut) / gold paid for purchases up to T.
// Collected units (gathered, looted) never count; crafted and disenchanted results count for the share made from bought reagents.
(function () {
  const $ = (id) => document.getElementById(id);
  const D = (id) => dash.data(id);
  const LS = { get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } } };

  const gsc = (c) => {
    c = Math.round(c || 0);
    const neg = c < 0; c = Math.abs(c);
    const g = Math.floor(c / 10000), s = Math.floor((c % 10000) / 100), k = c % 100, p = [];
    if (g) p.push(g + "g"); if (s) p.push(s + "s"); if (k || !p.length) p.push(k + "c");
    return (neg ? "-" : "") + p.join(" ");
  };
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (t) => { const d = new Date(t); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  const ymdhm = (t) => { const d = new Date(t); return ymd(t) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  const x2 = (m) => (m == null ? "—" : m.toFixed(2) + "x");
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // ---------- the editable texts of the slide (kept in this browser) ----------
  const TEXT_DEFAULT = {
    brand: "Blackrock Capital", fund: "TITS I", kicker: "TRACK RECORD", title: "The CIO’s results",
    lead: "LJ Nippeyheimer’s historical development, shown as a multiple of starting gold (1.0x = money back).",
    note: "Past performance is no guarantee of future returns.",
    foot: "In-game gold only. Returns are not guaranteed. Not affiliated with BlackRock, Inc. or Blizzard Entertainment.", page: "5",
  };
  const TEXT = Object.assign({}, TEXT_DEFAULT, LS.get("fund_text") || {});
  const ed = (key, tag, cls) => "<" + tag + (cls ? ' class="' + cls + '"' : "") + ' contenteditable="true" data-t="' + key + '" spellcheck="false">' + esc(TEXT[key]) + "</" + tag + ">";

  // ---------- the numbers ----------
  function compute(P) {
    const need = ["ledger_all", "hist", "snaps", "latest", "hold_totals", "gamedb", "recipes"].map(D);
    if (need.some((d) => d.status === "error")) return { err: "Could not load the data: " + (need.find((d) => d.status === "error").error || {}).message };
    if (need.some((d) => d.status !== "ok")) return null;
    const [ledger, hist, snaps, latest, htot, gdb] = need.map((d) => d.data), t0 = snaps.length ? snaps[0].t : Infinity;
    const db = gdb[0];
    if (!db) return { err: "Connect your game file above." };
    const toT = (date, time) => new Date(date + "T" + (time || "12:00") + ":00").getTime();

    // every event that changes what you hold, oldest first (on the same second: what goes out before what comes in)
    const ev = [];
    for (const l of ledger) ev.push({ t: toT(l.date, l.time), kind: l.how, id: l.id, q: l.qty, u: l.unit });
    const FLOW_OUT = { craft_use: 1, disenchant: 1, used: 1, traded: 1, guildbank: 1 }, FLOW_IN = { craft_made: 1, de_made: 1 };
    for (const e of Object.values(db.events || {})) {
      if (!e || e.id == null || !(Number(e.qty) > 0)) continue;
      if (FLOW_OUT[e.kind] || FLOW_IN[e.kind]) ev.push({ t: Number(e.t) * 1000, kind: e.kind, id: Number(e.id), q: Number(e.qty), batch: e.craft != null ? String(e.craft) : null });
    }
    // crafts saved before addon v0.5.6 can lack their craft_made event (the first unit of an item never held before was missed):
    // when a batch used reagents but made nothing, and exactly one of Blizzard's recipes uses exactly those reagents, its result is added
    const recipes = D("recipes").status === "ok" ? D("recipes").data : [];
    const used = new Map(), made = new Set();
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
      const outs = new Set(hits.map((h) => Number(h.out)));
      if (outs.size !== 1) continue;
      const h = hits[0], r0 = (typeof h.r === "string" ? JSON.parse(h.r) : h.r)[0];
      const crafts = u.r.get(Number(r0[0])) / r0[1];
      ev.push({ t: u.t + 1, kind: "craft_made", id: Number(h.out), q: Math.max(1, Math.round(crafts * (Number(h.q) || 1))), batch: b, added: true });
    }
    const ORDER = { bought: 0, collected: 0, buyback: 0, sold: 1, vendored: 1, craft_use: 1, disenchant: 1, used: 1, traded: 1, guildbank: 1, craft_made: 2, de_made: 2 };
    ev.sort((a, b) => a.t - b.t || ORDER[a.kind] - ORDER[b.kind]);
    const buys = ev.filter((e) => e.kind === "bought");
    if (!buys.length) return { err: "No purchases in the game file yet." };

    const byId = new Map(hist.map((r) => [r.id, r]));
    const nowMap = new Map(latest.map((r) => [r.id, r.min]));
    const priceAt = (id, T, final) => {
      if (final && nowMap.has(id)) return nowMap.get(id);
      const h = byId.get(id); if (!h) return null;
      let k = -1; for (let i = 0; i < snaps.length; i++) if (snaps[i].t <= T) k = i;
      for (let i = k; i >= 0; i--) if (h.m[i] != null) return h.m[i];
      for (let i = Math.max(0, k + 1); i < snaps.length; i++) if (h.m[i] != null) return h.m[i];   // before tracking started: the first price seen
      return null;
    };
    const held = htot.length ? new Map(htot.map((r) => [r.id, r.total])) : null;

    function stateAt(T, final) {
      const S = new Map(), batch = new Map();
      let paid = 0, rev = 0;
      const st = (id) => { let s = S.get(id); if (!s) { s = { b: 0, c: 0, cost: 0 }; S.set(id, s); } return s; };
      const take = (s, q) => {   // removes q units; returns the bought share of them
        if (s.b + s.c < q) s.c += q - (s.b + s.c);   // units held before tracking
        const fb = s.b + s.c > 0 ? s.b / (s.b + s.c) : 0;
        if (s.b > 0) s.cost *= Math.max(0, 1 - q * fb / s.b);
        s.b -= q * fb; s.c -= q * (1 - fb);
        return fb;
      };
      for (const e of ev) {
        if (e.t > T) break;
        const s = st(e.id);
        if (e.kind === "bought") { s.b += e.q; s.cost += e.q * e.u; paid += e.q * e.u; }
        else if (e.kind === "collected") s.c += e.q;
        else if (e.kind === "sold" || e.kind === "vendored") rev += e.q * e.u * take(s, e.q);
        else if (e.kind === "buyback") { const fb = s.b + s.c > 0 ? s.b / (s.b + s.c) : 0; rev -= e.q * e.u * fb; s.b += e.q * fb; s.c += e.q * (1 - fb); }
        else if (FLOW_OUT[e.kind]) {
          const fb = take(s, e.q);
          if (e.batch && (e.kind === "craft_use" || e.kind === "disenchant")) { const bt = batch.get(e.batch) || { b: 0, n: 0 }; bt.b += e.q * fb; bt.n += e.q; batch.set(e.batch, bt); }
        } else if (FLOW_IN[e.kind]) {
          const bt = e.batch && batch.get(e.batch), sh = bt && bt.n ? bt.b / bt.n : 0;
          s.b += e.q * sh; s.c += e.q * (1 - sh);
        }
      }
      let value = 0, unpriced = 0, atCost = 0;
      for (const [id, s] of S) {
        let b = s.b;
        if (final && held) {   // what the game shows now wins: units gone without a record leave in proportion
          const H = held.get(id) || 0, tot = s.b + s.c;
          if (tot > H) b = tot > 0 ? s.b * H / tot : 0;
        }
        if (b < 1e-6) continue;
        // before Blizzard's prices were tracked, or for an item never listed: held at what was paid (crafted results carry no cost)
        const p = T < t0 ? null : priceAt(id, T, final);
        if (p == null) { atCost += s.b > 0 ? s.cost * b / s.b : 0; if (T >= t0) unpriced++; continue; }
        value += b * Math.round(p * 0.95);
      }
      value += atCost;
      return { T: T, pre: T < t0, atCost: atCost, paid: paid, rev: rev, value: value, mult: paid > 0 ? (rev + value) / paid : null, unpriced: unpriced };
    }

    const start = buys[0].t, end = Date.now(), pts = [];
    for (let i = 1; i <= P; i++) {
      const T = i === P ? end : start + (end - start) * i / P;
      const r = stateAt(T, i === P);
      r.from = start + (end - start) * (i - 1) / P; r.to = T;
      pts.push(r);
    }
    return { pts: pts, start: start, end: end, snap: snaps.length ? snaps[snaps.length - 1].t : null, file: Object.keys(db.chars || {}).length };
  }

  // ---------- the chart ----------
  function chart(pts) {
    const W = 960, H = 300, L = 52, R = 16, T = 18, B = 54;
    const maxM = Math.max(2, ...pts.map((p) => p.mult || 0));
    const top = Math.ceil(maxM * 1.1 * 2) / 2;
    const y = (v) => T + (H - T - B) * (1 - v / top), n = pts.length, cw = (W - L - R) / n, x = (i) => L + cw * (i + 0.5);
    let s = '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Multiple of starting gold per period" font-family="Helvetica Neue, Arial, sans-serif">';
    const step = top <= 2 ? 1 : top <= 4 ? 1 : 2;
    for (let v = 0; v <= top + 1e-9; v += step / 2) {
      if (Math.abs(v - 1) < 1e-9) continue;
      const lbl = Number.isInteger(v / step) || v === 0;
      s += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="#e6e8ec" stroke-width="1"/>';
      if (lbl) s += '<text x="' + (L - 10) + '" y="' + (y(v) + 4) + '" font-size="11" fill="#8a8f99" text-anchor="end">' + v.toFixed(1) + "x</text>";
    }
    s += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(1) + '" y2="' + y(1) + '" stroke="#c9a56b" stroke-width="1.3" stroke-dasharray="5 4"/>';
    s += '<text x="' + (L - 10) + '" y="' + (y(1) + 4) + '" font-size="11" fill="#8a8f99" text-anchor="end">1.0x</text>';
    const ok = pts.map((p, i) => (p.mult == null ? null : [x(i), y(p.mult)])).filter(Boolean);
    if (ok.length > 1) s += '<polyline points="' + ok.map((a) => a[0].toFixed(1) + "," + a[1].toFixed(1)).join(" ") + '" fill="none" stroke="#14213d" stroke-width="2.2" stroke-linejoin="round"/>';
    pts.forEach((p, i) => {
      s += '<text x="' + x(i) + '" y="' + (H - B + 24) + '" font-size="12" fill="#5b6272" text-anchor="middle">Period ' + (i + 1) + "</text>";
      s += '<text x="' + x(i) + '" y="' + (H - B + 40) + '" font-size="10" fill="#8a8f99" text-anchor="middle">' + ymd(p.from).slice(5) + " – " + ymd(p.to).slice(5) + "</text>";
      if (p.mult == null) return;
      const tip = "Period " + (i + 1) + ": " + ymdhm(p.from) + " – " + ymdhm(p.to) + "\nMultiple " + x2(p.mult) + "\nPaid in " + gsc(p.paid) + "\nReceived from sales " + gsc(p.rev) + "\nHeld, after the 5% cut " + gsc(p.value) + (p.atCost ? " (of which " + gsc(p.atCost) + " at what was paid: no price tracked " + (p.pre ? "yet" : "for those items") + ")" : "");
      const col = p.mult >= 1 ? "#1e8a4c" : "#c0392b";
      s += '<g><title>' + esc(tip) + '</title><circle cx="' + x(i) + '" cy="' + y(p.mult) + '" r="5" fill="#fff" stroke="#14213d" stroke-width="2"/>';
      s += '<text x="' + x(i) + '" y="' + (y(p.mult) - 12) + '" font-size="13" font-weight="700" fill="' + col + '" text-anchor="middle">' + x2(p.mult) + "</text></g>";
    });
    return s + "</svg>";
  }

  // ---------- the slide ----------
  let last = null;
  function render() {
    const P = Number($("f-periods").value) || 5;
    const r = compute(P);
    const st = $("f-status");
    if (!r) { st.textContent = "Loading…"; return; }
    if (r.err) { st.textContent = r.err; $("f-download").disabled = true; if (!last) paint(null); return; }
    last = r;
    st.textContent = "From " + ymdhm(r.start) + " to " + ymdhm(r.end) + " · prices " + (r.snap ? ymdhm(r.snap) : "—");
    $("f-download").disabled = false;
    paint(r);
  }
  function paint(r) {
    const el = $("slide");
    if (document.activeElement && el.contains(document.activeElement)) return;   // don't redraw while you type
    const logo = '<svg width="30" height="22" viewBox="0 0 30 22" aria-hidden="true"><path d="M1 20 L10 4 L19 20 Z" fill="#14213d"/><path d="M11 20 L20 6 L29 20 Z" fill="#2b3a5c"/><rect x="1" y="20.5" width="28" height="1.5" fill="#c9a56b"/></svg>';
    let body;
    if (r) {
      const p = r.pts[r.pts.length - 1], cls = (v) => (v >= 0 ? "up" : "down");
      body = chart(r.pts) +
        '<div class="stats">' +
        '<div title="Everything paid for purchases"><div class="k">Gold invested</div><div class="v">' + gsc(p.paid) + "</div></div>" +
        '<div title="Sales of bought units, after the 5% auction cut"><div class="k">Received</div><div class="v">' + gsc(p.rev) + "</div></div>" +
        '<div title="Bought units still held, at today’s lowest price after the 5% cut"><div class="k">Holdings now</div><div class="v">' + gsc(p.value) + "</div></div>" +
        '<div title="Received + holdings now − gold invested"><div class="k">Result</div><div class="v ' + cls(p.rev + p.value - p.paid) + '">' + (p.rev + p.value - p.paid >= 0 ? "+" : "") + gsc(p.rev + p.value - p.paid) + " · " + x2(p.mult) + "</div></div>" +
        "</div>";
    } else body = '<p class="note">No data yet.</p>';
    el.innerHTML =
      '<div class="top"><div class="brand">' + logo + ed("brand", "span") + "</div>" + ed("fund", "span", "fund") + "</div>" +
      ed("kicker", "div", "kicker") + ed("title", "h1") + ed("lead", "p", "lead") + body + ed("note", "p", "note") +
      '<div class="foot">' + ed("foot", "span") + ed("page", "span") + "</div>";
  }
  document.addEventListener("input", (e) => {
    const k = e.target && e.target.dataset ? e.target.dataset.t : null;
    if (!k) return;
    TEXT[k] = e.target.textContent; LS.set("fund_text", TEXT);
  });
  document.addEventListener("focusout", () => setTimeout(() => last && paint(last), 0));

  // ---------- download: one HTML file with the slide and its styles, no scripts ----------
  async function download() {
    const css = await fetch("fund.css", { cache: "no-store" }).then((r) => r.text()).catch(() => "");
    const slideCss = css.slice(Math.max(0, css.indexOf("/* ---------- slide")));
    const clone = $("slide").cloneNode(true);
    clone.querySelectorAll("[contenteditable]").forEach((n) => { n.removeAttribute("contenteditable"); n.removeAttribute("spellcheck"); n.removeAttribute("data-t"); });
    const html = "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>" + esc(TEXT.title + " · " + TEXT.brand) + "</title><style>body{margin:0;padding:16px;background:#3a3f47;}" + slideCss + "</style></head><body><article class=\"slide\">" + clone.innerHTML + "</article></body></html>\n";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    a.download = "CIO results " + ymd(Date.now()) + ".html";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  $("f-periods").value = String(LS.get("fund_periods") || 5);
  $("f-periods").addEventListener("change", () => { LS.set("fund_periods", Number($("f-periods").value)); render(); });
  $("f-download").addEventListener("click", download);
  dash.onData(() => setTimeout(render, 0));
  render();
})();
