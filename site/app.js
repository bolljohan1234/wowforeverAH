(function () {
  const U = window.WOWUI, el$ = U.el$;
  const WOW = (window.WOW = { id: null, q: "", msg: {} });
  // ---------- speed: each dataset is read once per data change ----------
  // The copy is kept until the next data change (dash.onData), so the lookup tables built from it (categories, icons, names, variants) are built once instead of once per row.
  const DC = new Map();
  dash.onData(() => { DC.clear(); });
  const D = (id) => { let v = DC.get(id); if (v === undefined) { v = dash.data(id); DC.set(id, v); } return v; };
  const rowsOf = (id) => { const d = D(id); return d.status === "ok" ? d.data : []; };
  // Every search box matches the same way: all typed words must be in the name, in any order; capitals, apostrophes and punctuation don't matter
  const plain = (s) => String(s == null ? "" : s).toLowerCase().replace(/['’`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const matcher = (q) => { const w = plain(q).split(" ").filter(Boolean); return (name) => { const n = plain(name); return w.every((x) => n.includes(x)); }; };
  // Category filter (item class and type as the auction house shows them), applied to the portfolio and to every big table
  WOW.cat = { cls: "", sub: "" };
  let CATC = null;
  const catMap = () => { const d = rowsOf("cats"); if (!CATC || CATC.d !== d) CATC = { d: d, m: new Map(d.map((r) => [r.id, r])) }; return CATC.m; };
  const catActive = () => !!WOW.cat.cls;
  const catOk = (id) => {
    if (!WOW.cat.cls) return true;
    const c = catMap().get(id);
    if (WOW.cat.cls === "__none") return !c;
    return !!c && c.cls === WOW.cat.cls && (!WOW.cat.sub || c.sub === WOW.cat.sub);
  };
  // Portfolio scope: everything (Total), only what you bought (Invested) or only what you collected (Collected)
  WOW.pfScope = "total";
  const scopeRow = (r, sc) => {
    const inv = sc === "invested", q = inv ? r.held_b : r.held_c, sq = inv ? r.sold_b : r.sold_c;
    const value = r.price != null && q > 0 ? r.price * q : (q > 0 ? null : 0), cost = inv ? r.cost : 0;
    const after = r.price != null && q > 0 ? Math.round(r.price * 0.95) * q : (q > 0 ? null : 0);
    const pl = value == null ? null : value - cost, after_pl = after == null ? null : after - cost;
    const real = inv ? r.realized_b + cost : r.realized_c, unreal = q > 0 ? (after == null ? 0 : after) - cost : 0;
    return Object.assign({}, r, { real: real, unreal: unreal, qty: q, sold: sq, cost: cost, value: value, pl: pl, pct: pl == null || !cost ? null : pl / cost, after: after, after_pl: after_pl, after_pct: after_pl == null || !cost ? null : after_pl / cost,
      vendor_value: r.vendor == null || !q ? null : r.vendor * q, revenue: inv ? r.revenue_b : r.revenue_c, realized: inv ? r.realized_b : r.realized_c, paid: inv ? r.paid : 0, collected: inv ? 0 : r.collected,
      avg_sale: r.avg_sale, avg: inv ? r.avg : null });
  };
  const scopedLP = () => { const sc = WOW.pfScope, L = rowsOf("ledger_pl").filter((r) => catOk(r.id)); return sc === "total" ? L : L.map((r) => scopeRow(r, sc)).filter((r) => r.qty > 0 || r.sold > 0); };
  const scopedPortfolio = () => {
    const base = rowsOf("portfolio")[0]; if (!base || (WOW.pfScope === "total" && !catActive())) return base ? [base] : [];
    const pl = scopedLP(), held = pl.filter((r) => r.qty > 0), priced = held.filter((r) => r.value != null);
    const invested = priced.reduce((a, r) => a + r.cost, 0), value = priced.reduce((a, r) => a + r.value, 0), realized = pl.reduce((a, r) => a + r.realized, 0), paid = pl.reduce((a, r) => a + (r.paid || 0), 0);
    return [Object.assign({}, base, { invested: invested, value: value, pl: value - invested, pct: invested ? (value - invested) / invested : null, paid: paid, after_cut: Math.round(value * 0.95) - invested, profit_today: realized + Math.round(value * 0.95),
      realized: realized, total: realized + value - invested, total_pct: invested ? (realized + value - invested) / invested : null, revenue: pl.reduce((a, r) => a + r.revenue, 0),
      real: pl.reduce((a, r) => a + (r.real || 0), 0), unreal: pl.reduce((a, r) => a + (r.unreal || 0), 0),
      unpriced: held.length - priced.length, floor: held.reduce((a, r) => a + (r.vendor_value || 0), 0), floor_known: held.filter((r) => r.vendor_value != null).length })];
  };
  const scopedPF = () => { const sc = WOW.pfScope, rows = rowsOf("pf_items").filter((r) => catOk(r.id)); if (sc === "total") return rows;
    const F = new Map(rowsOf("ledger_pl").map((r) => [r.id, sc === "invested" ? r.fb : 1 - r.fb]));
    return rows.map((r) => { const f = F.get(r.id) || 0; return Object.assign({}, r, { qty: r.qty * f, value: r.value == null ? null : r.value * f }); }).filter((r) => r.qty > 0); };
  const rowsS = (id) => (id === "ledger_pl" ? scopedLP() : id === "portfolio" ? scopedPortfolio() : id === "pf_items" ? scopedPF() : rowsOf(id));

  // ---------- tables are flat lists; an item's category shows when you hover its name (grouping can be turned back on with WOW.group) ----------
  const catText = (id) => { const c = catMap().get(id); return c ? c.cls + (c.sub ? " – " + c.sub : "") : "Not yet categorised"; };
  WOW.group = false; WOW.grpState = new Map(); WOW.grpAll = null;   // grpState: key -> true when the user opened it, false when closed
  const NOCAT = "Not yet categorised";
  const RD = new WeakMap(), GSUM = {};            // RD: row element -> its data row; GSUM: table key -> (rows) => cells for every column
  const reg = (r, el) => { RD.set(el, r); return el; };
  const BIG = 30;                                  // lists longer than this start with the categories closed
  // items that are sold in several versions (bonus ids; real suffix names can be added later) get a "N variants" button that lists each version with its own price
  const VAR = { src: null, map: null };
  const varMap = () => { const d = D("variants"); if (d.status !== "ok") return null;
    if (VAR.src !== d.data) { VAR.src = d.data; VAR.map = new Map(); for (const r of d.data) { if (!VAR.map.has(r.id)) VAR.map.set(r.id, []); VAR.map.get(r.id).push(r); } for (const l of VAR.map.values()) l.sort((a, b) => a.lo - b.lo); }
    return VAR.map; };
  const variantLabel = (b) => "variant " + b;
  const VCOL = [["lo", /^(lowest now|buy at \(lowest now\)|item lowest now)$/i, 1], ["md", /^median now$/i, 1], ["q", /^units for sale$/i, 0], ["n", /^(listings|item listings)$/i, 0]];
  function regroup(tb, key) {
    if (tb._busy) return; tb._busy = true;
    try {
      const table = tb.closest("table"); if (!table) return;
      key = key || table.dataset.tv || tb.dataset.draw;
      [...tb.querySelectorAll("tr.grp, tr.vrow")].forEach((r) => r.remove());
      const vm = varMap(), heads = [...table.querySelectorAll("thead th")].map((t) => t.textContent.trim());
      const vcols = vm ? VCOL.map(([k, re, coin]) => [k, heads.findIndex((h) => re.test(h)), coin]).filter((c) => c[1] >= 0) : [];
      const vmap = new Map();
      if (vm && vcols.length) for (const r of tb.querySelectorAll("tr[data-item]")) {
        const list = vm.get(+r.dataset.item); if (!list || list.length < 2) continue;
        const vk = key + "|v|" + r.dataset.item, open = WOW.grpState.get(vk) === true, first = r.children[0];
        let b = first.querySelector("button.vtoggle");
        if (!b) { b = el$("button", "btn sm vtoggle"); b.type = "button"; first.append(" ", b); }
        b.dataset.vk = vk; b.textContent = (open ? "▾ " : "▸ ") + list.length + " variants"; b.setAttribute("aria-expanded", String(open));
        // sub-rows are only built for items whose variants are open (building them for every item made each click slow)
        const rows = !open ? [] : list.map((v) => { const t = el$("tr", "vrow"); t.dataset.vfor = r.dataset.item; for (let i = 0; i < heads.length; i++) t.append(el$("td"));
          t.children[0].append(el$("span", "vname", "↳ " + variantLabel(v.b)));
          for (const [k, i, coin] of vcols) t.children[i].append(coin ? U.coin(v[k]) : U.num(v[k]));
          t.hidden = !open; return t; });
        r.after(...rows); vmap.set(r, rows);
      }
      const kids = [...tb.children].filter((r) => !r.classList.contains("vrow"));
      const items = kids.filter((r) => r.dataset && r.dataset.item);
      items.forEach((r) => { r.hidden = false; const c0 = r.children[0]; if (c0 && catMap().size && !c0.querySelector("[data-tip]")) c0.title = catText(+r.dataset.item); });
      const sorted = TV[key] && TV[key].col != null;   // sorted by a column: one flat list in that order, no category groups
      if (!WOW.group || items.length < 2 || !catMap().size || sorted) return;
      const cols = table.querySelectorAll("thead th").length || 1, by = new Map(), sumFn = GSUM[key];
      for (const r of items) {
        const c = catMap().get(+r.dataset.item), cls = c ? c.cls : NOCAT, sub = c ? c.sub || "Other" : "";
        if (!by.has(cls)) by.set(cls, new Map());
        const m = by.get(cls); if (!m.has(sub)) m.set(sub, []); m.get(sub).push(r);
      }
      const rest = kids.filter((r) => !(r.dataset && r.dataset.item));
      const placeV = (r, hidden) => { for (const v of vmap.get(r) || []) { v.hidden = hidden || v.dataset.shut === "1"; out.push(v); } };
      const out = [];
      const closedNow = (k, def) => (WOW.grpState.has(k) ? !WOW.grpState.get(k) : def);
      const head = (level, label, rows, k, def) => {
        const tr_ = el$("tr", "grp g" + level), td = el$("td"); tr_.dataset.gk = k; tr_.dataset.def = def ? "1" : "";
        const open = !closedNow(key + "|" + k, def), n = rows.length;
        td.append(el$("span", "garrow", open ? "▾ " : "▸ "), el$("b", "", label), el$("span", "sm", "  " + n + (n === 1 ? " item" : " items")));
        tr_.append(td);
        const data = sumFn ? rows.map((r) => RD.get(r)).filter(Boolean) : [];
        if (sumFn && data.length === rows.length) {
          const cells = sumFn(data).slice(1);
          cells.forEach((c) => { const t = el$("td"); if (c instanceof Node) t.append(c); else t.textContent = c == null ? "" : c; tr_.append(t); });
          while (tr_.children.length < cols) tr_.append(el$("td"));
        } else td.colSpan = cols;
        return tr_;
      };
      const defCls = WOW.grpAll ? WOW.grpAll === "closed" : items.length > BIG;
      for (const [cls, subs] of by) {
        const clsRows = [...subs.values()].flat(), clsClosed = closedNow(key + "|" + cls, defCls);
        out.push(head(1, cls, clsRows, cls, defCls));
        for (const [sub, rows] of subs) {
          const sk = cls + "|" + sub, subClosed = closedNow(key + "|" + sk, false);
          if (sub) { const h = head(2, sub, rows, sk, false); if (clsClosed) h.hidden = true; out.push(h); }
          rows.forEach((r) => { r.hidden = clsClosed || subClosed; out.push(r); placeV(r, r.hidden || !(WOW.grpState.get(key + "|v|" + r.dataset.item) === true)); });
        }
      }
      tb.replaceChildren(...out, ...rest);
    } finally { tb._busy = false; GROBS.takeRecords(); }
  }
  const GROBS = new MutationObserver((recs) => { new Set(recs.map((r) => r.target)).forEach((t) => regroup(t)); });
  const grpClick = (tb, key) => tb.addEventListener("click", (e) => {
    const vb = e.target.closest("button.vtoggle");
    if (vb) { const vk = vb.dataset.vk; WOW.grpState.set(vk, WOW.grpState.get(vk) !== true); regroup(tb, key); return; }
    const h = e.target.closest("tr.grp"); if (!h) return;
    const k = key + "|" + h.dataset.gk, was = WOW.grpState.has(k) ? !WOW.grpState.get(k) : !!h.dataset.def;
    WOW.grpState.set(k, was);   // was closed -> now open
    regroup(tb, key);
  });
  const redrawGrouped = () => { document.querySelectorAll("table[data-tv] tbody[data-draw]").forEach((t) => regroup(t)); };
  document.querySelectorAll("table[data-tv] tbody[data-draw]").forEach((tb) => { GROBS.observe(tb, { childList: true }); grpClick(tb, tb.closest("table").dataset.tv || tb.dataset.draw); });

  // ---------- category filter bar ----------
  const CAT_REDRAW = ["s_value", "s_profit", "s_iftoday", "s_split", "pos_note", "ledger_rows", "purch_rows", "mylist_rows", "ch_pie", "ch_pl", "ch_pfseries", "pfchips", "pos_chips", "hold_pick", "catsel", "ch_movers", "ch_supply", "ch_sell", "ch_opp"];
  function catChanged() { CAT_REDRAW.forEach((n) => dash.draw(n)); TVKEYS.forEach((k) => redrawTable(k)); }
  dash.draw("catsel", (el) => {
    // the variants list is read here, inside a drawing, so it loads once with the page; when it arrives the tables add their variant buttons
    if (D("variants").status === "ok" && !WOW._varSeen) { WOW._varSeen = true; setTimeout(redrawGrouped, 0); }
    if (!ready(el, ["cats"])) return;
    if (!WOW._catsSeen) { WOW._catsSeen = true; setTimeout(() => { TVKEYS.forEach((k) => redrawTable(k)); dash.draw('pfchips'); dash.draw('ch_pfseries'); }, 0); }
    const all = rowsOf("cats"), by = new Map();
    for (const r of all) by.set(r.cls, (by.get(r.cls) || 0) + 1);
    const mk = (label) => { const s = el$("select", "tfilter"); s.setAttribute("aria-label", label); return s; };
    const opt = (v, t, sel) => { const o = el$("option", "", t); o.value = v; o.selected = sel; return o; };
    const cs = mk("Item class"), ss = mk("Item type");
    cs.append(opt("", "All categories (" + U.num(all.length) + " items)", !WOW.cat.cls));
    [...by].sort((a, b) => (a[0] < b[0] ? -1 : 1)).forEach(([c, n]) => cs.append(opt(c, c + " (" + U.num(n) + ")", WOW.cat.cls === c)));
    cs.append(opt("__none", "Not yet categorised", WOW.cat.cls === "__none"));
    const subs = new Map();
    for (const r of all) if (r.cls === WOW.cat.cls) subs.set(r.sub || "Other", (subs.get(r.sub || "Other") || 0) + 1);
    ss.append(opt("", WOW.cat.cls && WOW.cat.cls !== "__none" ? "All types" : "Pick a category first", !WOW.cat.sub));
    ss.disabled = !subs.size;
    [...subs].sort((a, b) => (a[0] < b[0] ? -1 : 1)).forEach(([c, n]) => ss.append(opt(c === "Other" ? "" : c, c + " (" + U.num(n) + ")", WOW.cat.sub === c)));
    cs.onchange = () => { WOW.cat = { cls: cs.value, sub: "" }; catChanged(); };
    ss.onchange = () => { WOW.cat.sub = ss.value; catChanged(); };
    const clr = el$("button", "btn sm", "Clear"); clr.type = "button"; clr.disabled = !WOW.cat.cls; clr.onclick = () => { WOW.cat = { cls: "", sub: "" }; catChanged(); };
    const lab = el$("span", "lbl", "Category");
    const info = el$("span", "sm", "");
    el.replaceChildren(lab, cs, ss, clr, info);
  });

  // ---------- charts follow their box: drawn again whenever the box gets a new width ----------
  // (a chart drawn while its tab or section was hidden comes out at the 280 px minimum; this draws it again once it is shown, and on window resize)
  const CHART_W = new WeakMap();
  const chartRO = new ResizeObserver((ents) => {
    const names = new Set();
    ents.forEach((en) => {
      const el = en.target, w = Math.round(en.contentRect.width);
      if (!w) { CHART_W.delete(el); return; }   // hidden: forget the width, so showing it draws again
      if (CHART_W.get(el) === w) return;
      CHART_W.set(el, w); names.add(el.dataset.draw);
    });
    if (names.size) requestAnimationFrame(() => names.forEach((n) => dash.draw(n)));
  });
  document.querySelectorAll(".chartbox[data-draw]").forEach((x) => chartRO.observe(x));

  // ---------- expand button on every chart card: opens the card at 80% of the screen ----------
  const EXPAND_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  let modal = null;
  function closeChart() {
    if (!modal) return;
    const { card, holder, ov, btn } = modal; modal = null;
    holder.replaceWith(card); ov.remove(); document.body.classList.remove("cm-open");
    btn.title = "Expand"; btn.setAttribute("aria-label", "Expand");
  }
  function openChart(card, btn) {
    closeChart();
    const fold = card.closest("details"), prev = card.previousElementSibling;
    const titleEl = card.querySelector("h3,h4,summary") || (prev && prev.matches("h3,h4") ? prev : null) || (fold ? fold.querySelector(":scope > summary") : null);
    const ov = el$("div", "chart-modal"), box = el$("div", "cm-box"), head = el$("div", "cm-head"), body = el$("div", "cm-body"), x = el$("button", "cm-close", "✕");
    x.type = "button"; x.title = "Close (Esc)"; x.setAttribute("aria-label", "Close");
    head.append(el$("span", "cm-title", titleEl ? titleEl.textContent.replace(/[▸▾]/g, "").trim() : "Chart"), x);
    const holder = document.createComment("chart card");
    card.replaceWith(holder); body.append(card); box.append(head, body); ov.append(box);
    ov.setAttribute("role", "dialog"); ov.setAttribute("aria-modal", "true");
    (document.querySelector(".wow") || document.body).append(ov); document.body.classList.add("cm-open");   // inside the page root, so the card keeps its styles
    btn.title = "Close"; btn.setAttribute("aria-label", "Close");
    modal = { card: card, holder: holder, ov: ov, btn: btn };
    x.addEventListener("click", closeChart);
    ov.addEventListener("click", (e) => { if (e.target === ov) closeChart(); });
    card.querySelectorAll(".chartbox[data-draw]").forEach((c) => dash.draw(c.dataset.draw));
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeChart(); });
  document.querySelectorAll(".chartbox[data-draw]").forEach((cb) => {
    // the card is the panel the chart sits in when it is the panel's only chart; otherwise a small frame around the chart
    let card = cb.closest(".panel");
    if (!card || card.querySelectorAll(".chartbox").length !== 1) { card = el$("div", "chartcard"); cb.replaceWith(card); card.append(cb); }
    card.classList.add("has-expand");
    const b = el$("button", "expand-btn"); b.type = "button"; b.title = "Expand"; b.setAttribute("aria-label", "Expand"); b.innerHTML = EXPAND_ICON;
    b.addEventListener("click", (e) => { e.stopPropagation(); if (modal && modal.card === card) closeChart(); else openChart(card, b); });
    card.append(b);
  });

  // ---------- "More" sections: redraw what is inside when opened (charts need their real width) ----------
  document.addEventListener("toggle", (e) => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement) || !d.open) return;
    d.querySelectorAll("[data-draw]").forEach((x) => dash.draw(x.dataset.draw));
  }, true);

  // ---------- tabs ----------
  // tabs that hold several pages, picked with the chips under the tabs: "Upcoming features" and "Guides"
  const GROUPS = { upcoming: ["opps", "market", "margins"], guides: ["bis", "food", "camp"] };
  WOW.grpSub = {};
  function openTab(name) {
    if (GROUPS[name]) name = WOW.grpSub[name] || GROUPS[name][0];
    const grp = Object.keys(GROUPS).find((g) => GROUPS[g].includes(name)) || null;
    if (grp) WOW.grpSub[grp] = name;
    document.querySelectorAll("[data-panel]").forEach((p) => { p.hidden = p.dataset.panel !== name; });
    document.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === (grp || name))));
    document.querySelectorAll("[data-grp]").forEach((b) => b.classList.toggle("off", b.dataset.grp !== grp));
    document.querySelectorAll("[data-up]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.up === name)));
    const tb = document.querySelector(".timebar"); if (tb) tb.classList.toggle("off", !["portfolio", "explorer", "info"].includes(name));   // only tabs with time charts
    const cb = document.querySelector(".catbar"); if (cb) cb.classList.toggle("off", grp === "guides");   // the category filter does not apply to the guides
    dash.setLink(name);
  }
  function openSub(name) {
    document.querySelectorAll("[data-subpanel]").forEach((p) => { p.hidden = p.dataset.subpanel !== name; });
    document.querySelectorAll("[data-subtab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.subtab === name)));
  }
  document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => openTab(b.dataset.tab)));
  document.querySelectorAll("[data-up]").forEach((b) => b.addEventListener("click", () => openTab(b.dataset.up)));
  document.querySelectorAll("[data-subtab]").forEach((b) => b.addEventListener("click", () => openSub(b.dataset.subtab)));
  document.querySelectorAll("[data-morecols]").forEach((b) => b.addEventListener("click", () => {
    const t = document.querySelector('table[data-tv="' + b.dataset.morecols + '"]'); if (!t) return;
    const on = t.classList.toggle("hidex");
    b.setAttribute("aria-pressed", String(!on));
  }));
  document.querySelectorAll("[data-jump]").forEach((b) => b.addEventListener("click", () => {
    const t = document.getElementById(b.dataset.jump); if (!t) return;
    if (t.tagName === "DETAILS") t.open = true;
    if (t.scrollIntoView) t.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  const startTab = location.hash.replace("#", "");
  if (startTab && document.querySelector('[data-panel="' + startTab + '"]')) openTab(startTab);

  // ---------- small helpers ----------
  const tn = (text, t) => { const s = el$("span", "", text); if (t) s.dataset.tone = t; return s; };
  const WH = "https://www.wowhead.com/forever/item=";
  function iconMap() {
    const n = D("names"), ic = D("icons");
    if (n.status !== "ok" || ic.status !== "ok") return null;
    if (WOW._icn && WOW._icn.n === n.data && WOW._icn.i === ic.data) return WOW._icn.map;
    const img = new Map(ic.data.map((r) => [r.name, r.data]));
    const map = new Map();
    for (const r of n.data) if (r.icon && img.has(r.icon)) map.set(r.id, img.get(r.icon));
    WOW._icn = { n: n.data, i: ic.data, map: map };
    return map;
  }
  function iconImg(id) {
    const icons = iconMap(), src = icons && icons.get(id);
    if (!src) return null;
    const im = el$("img", "ico"); im.src = src; im.alt = ""; im.width = 18; im.height = 18;
    return im;
  }
  U.setIcons((id) => { const m = iconMap(); return m ? m.get(id) || null : null; });
  function qualityOf(id) {
    const n = D("names");
    if (n.status !== "ok") return null;
    if (!WOW._q || WOW._q.src !== n.data) WOW._q = { src: n.data, map: new Map(n.data.map((r) => [r.id, r.q])) };
    const q = WOW._q.map.get(id);
    return q == null ? null : q;
  }
  function nameCell(name, id) {
    const w = el$("span", "namecell");
    const ic = iconImg(id);
    if (ic) w.append(ic, " ");
    if (id != null && !isNaN(id)) w.dataset.tip = id;
    const q = id != null && !isNaN(id) ? qualityOf(id) : null;
    w.append(q == null ? document.createTextNode(name) : el$("span", "nm q" + q, name));
    if (id != null && !isNaN(id)) {
      const a = el$("a", "wh", "↗");
      a.href = WH + id; a.target = "_blank"; a.rel = "noopener noreferrer";
      a.setAttribute("aria-label", "Open " + name + " on Wowhead"); a.title = "Open on Wowhead";
      w.append(" ", a);
    }
    return w;
  }
  function tr(key, cells, itemId) {
    const r = el$("tr");
    if (key != null) r.dataset.key = key;
    if (itemId != null && !isNaN(itemId)) { r.dataset.item = itemId; r.classList.add("pick"); if (itemId === WOW.id) r.classList.add("sel"); }
    cells.forEach((c) => { const td = el$("td"); if (c instanceof Node) td.append(c); else td.textContent = c == null ? "—" : c; r.append(td); });
    return r;
  }
  // "sold per day" number that shows the prices sold at when hovered
  function soldCell(v, id) { if (v == null) return "—"; const sp = el$("span", "salecell", U.num(v, 1)); if (id != null) sp.dataset.sales = id; return sp; }
  // true when every source is ready; otherwise clears (table bodies) or explains (everything else)
  function ready(el, ids) {
    const ss = ids.map((i) => D(i).status);
    if (ss.every((s) => s === "ok")) return true;
    if (el.tagName === "TBODY" || el.tagName === "DATALIST") el.replaceChildren();
    else if (ss.includes("error")) U.empty(el, "This part failed to load.");
    else el.replaceChildren();
    return false;
  }
  const snapInfo = () => {
    const s = rowsOf("snaps");
    return { n: s.length, first: s.length ? s[0].t : null, last: s.length ? s[s.length - 1].t : null };
  };
  // what the "normal price" average really covers: all snapshots from the last 7 days, so it grows from hours to 7 days
  const localToday = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  const signedShort = (v) => (v < 0 ? "−" : "+") + U.short(Math.abs(v));

  // ---------- sortable, filterable tables ----------
  const TV = {};
  const TVKEYS = ["chars", "pos", "log", "buy", "floor", "mup", "mdn", "sup", "sell", "scan", "mar", "purch", "mylist", "flip", "writ", "exp", "news", "food", "fish", "camp", "fpos", "finv", "ftr", "lchk"];
  const MAXROWS = 500;
  const LIMIT = { log: 25, buy: 10, floor: 10, flip: 10, writ: 10, mup: 10, mdn: 10, sup: 10, sell: 10, exp: 10, scan: 25, mar: 15, news: 15, lchk: 15 };
  const NOCATF = new Set(["food", "fish", "camp"]);   // the guides have no category picker
  function tv(key, rows, cols, text) {
    const s = TV[key] || {};
    let out = WOW.cat.cls && !NOCATF.has(key) ? rows.filter((r) => { const id = r.out != null ? r.out : r.id != null ? r.id : r.item_id; return id == null || catOk(id); }) : rows;   // recipes are filtered by the item they make
    if (s.q) { const hit = matcher(s.q); out = out.filter((r) => hit(text(r))); }
    if (s.col != null && cols[s.col]) {
      const f = cols[s.col], d = s.dir;
      out = out.slice().sort((a, b) => {
        const x = f(a), y = f(b), xn = x == null || (typeof x === "number" && !isFinite(x)), yn = y == null || (typeof y === "number" && !isFinite(y));
        if (xn || yn) return xn && yn ? 0 : xn ? 1 : -1;
        return d * (typeof x === "string" || typeof y === "string" ? String(x).localeCompare(String(y)) : x - y);
      });
    }
    const lim = LIMIT[key];
    const total = out.length;
    s.rows = out; TV[key] = s;   // everything that matches, for totals rows (the table may draw fewer)
    if (lim && !s.all && !s.q && total > lim) out = out.slice(0, lim);
    if (out.length > MAXROWS) out = out.slice(0, MAXROWS);   // never draw more rows than this; the line above the table says so
    if (s.total !== total || s.shown !== out.length) { s.total = total; s.shown = out.length; TV[key] = s; setTimeout(() => dash.draw("tv_" + key), 0); }
    return out;
  }
  const tbodyDraw = (key) => { const t = document.querySelector('table[data-tv="' + key + '"] tbody[data-draw]'); return t ? t.dataset.draw : null; };
  function redrawTable(key) { const n = tbodyDraw(key); if (n) dash.draw(n); dash.draw("tv_" + key); if (key === "scan") dash.draw("scanner_note"); }
  document.querySelectorAll("table[data-tv] thead th").forEach((th) => th.addEventListener("click", () => {
    const key = th.closest("table").dataset.tv, idx = Array.prototype.indexOf.call(th.parentNode.children, th);
    const s = TV[key] || (TV[key] = {});
    if (s.col === idx) s.dir = -s.dir; else { s.col = idx; s.dir = idx === 0 ? 1 : -1; }
    redrawTable(key);
  }));
  document.querySelectorAll("input.tfilter").forEach((inp) => inp.addEventListener("input", () => {
    const key = inp.dataset.tv; (TV[key] || (TV[key] = {})).q = plain(inp.value); redrawTable(key);
  }));
  TVKEYS.forEach((k) => dash.draw("tv_" + k, (el) => {
    const s = TV[k] || {};
    const th = s.col == null ? null : document.querySelector('table[data-tv="' + k + '"] thead th:nth-child(' + (s.col + 1) + ')');
    const txt = th ? "Sorted by " + th.textContent + (s.dir > 0 ? ", low to high" : ", high to low") + ". " : "";
    const kids = [document.createTextNode(txt)];
    if (th) { const g = el$("button", "btn sm", "Default order"); g.type = "button"; g.onclick = () => { s.col = null; TV[k] = s; redrawTable(k); }; kids.push(g, document.createTextNode(" ")); }
    if (LIMIT[k] && s.total > LIMIT[k]) {
      const capped = s.shown < s.total && (s.all || s.q);
      kids.push(document.createTextNode(" Showing " + U.num(s.shown) + " of " + U.num(s.total) + (capped ? " (at most " + MAXROWS + " rows are drawn: search or filter to narrow it down)" : s.q && !s.all ? " (all matches while filtering)" : "") + ". "));
      const b = el$("button", "btn sm", s.all ? "Show top " + LIMIT[k] : s.total > MAXROWS ? "Show first " + MAXROWS : "Show all " + U.num(s.total)); b.type = "button";
      b.onclick = () => { s.all = !s.all; TV[k] = s; redrawTable(k); };
      kids.push(b);
    }
    else if (s.total > s.shown) kids.push(document.createTextNode(" Showing " + U.num(s.shown) + " of " + U.num(s.total) + " (at most " + MAXROWS + " rows are drawn: filter to narrow it down). The total counts all of them."));
    el.replaceChildren(...kids);
  }));

  // ---------- headline figures ----------
  function stat(name, src, field, fmt) {
    dash.draw(name, (el) => {
      const d = D(src);
      if (d.status === "ok" && d.data && d.data[0]) {
        const out = fmt((name.indexOf("s_") === 0 ? rowsS(src)[0] : d.data[0])[field]);
        el.replaceChildren(out instanceof Node ? out : document.createTextNode(out));
        el.classList.remove("dash-skeleton");
      } else if (d.status === "loading") { el.textContent = "—"; el.classList.add("dash-skeleton"); }
      else { el.textContent = d.status === "error" ? "Failed to load" : "—"; el.classList.remove("dash-skeleton"); }
    });
  }
  const pctNode = (v) => tn(U.pct(v, true), v == null ? "" : U.tone(v));
  // "vs normal" everywhere: the % with what it rests on in the hover, greyed with "?" when it is weak (user 2026-12-07)
  let TRM_src = null, TRM = new Map();
  const trendOf = (id) => { const r = rowsOf("trends"); if (r !== TRM_src) { TRM_src = r; TRM = new Map(r.map((t) => [t.id, t])); } return TRM.get(id); };
  function devCell(id, dev, inCard) {
    const T = trendOf(id);
    if (dev === undefined) dev = T ? T.dev7 : null;
    if (dev == null) { const s = el$("span", "muted", "—"); s.title = "No normal price yet: needs 4+ hourly prices over 12+ hours in the last 7 days"; return s; }
    const s = pctNode(dev);
    if (!T || !T.avg7) return s;
    const why = [];
    if (T.nc != null && T.nc < 24) why.push("only " + T.nc + " hourly prices");
    if (T.n < 3) why.push(T.n + " listing" + (T.n === 1 ? "" : "s") + " now");
    if (T.nsw != null && Math.abs(dev) < T.nsw) why.push("within its usual swing");
    s.title = ["Lowest now " + U.coinText(T.now) + " · normal " + U.coinText(T.avg7),
      T.nc != null ? "Normal = median of " + T.nc + " hourly lowest prices, " + U.when(T.nf) + " – " + U.when(T.nl) : "Normal = average of the snapshots",
      T.nlo != null ? "7-day low " + U.coinText(T.nlo) + " · high " + U.coinText(T.nhi) : "",
      T.nsw != null ? "Usually moves ±" + (T.nsw * 100).toFixed(1) + "% around normal" : "",
      T.weak ? "Weak: " + (why.join(", ") || "too little data") : "",
      inCard ? "The normal price is the blue-grey line on the price chart" : "Click the row for the price chart with the normal line"].filter(Boolean).join("\n");
    if (T.weak) { s.classList.add("weak"); s.append("?"); }
    return s;
  }
  stat("s_value", "portfolio", "value", (v) => U.coin(v, { trim: true }));
  // "Profit" is only what sales have made; what you would make selling everything today is shown under it
  stat("s_profit", "portfolio", "real", (v) => U.coin(v, { signed: true, tone: true, trim: true }));
  stat("s_iftoday", "portfolio", "unreal", (v) => U.coin(v, { signed: true, tone: true, trim: true }));
  stat("t_worth", "portfolio", "value", (v) => U.coin(v, { trim: true }));
  stat("t_profit", "portfolio", "real", (v) => U.coin(v, { signed: true, tone: true, trim: true }));
  stat("t_iftoday", "portfolio", "unreal", (v) => U.coin(v, { signed: true, tone: true, trim: true }));
  dash.draw("status_strip", (el) => {
    const r = D("runs_summary"), s = D("snaps");
    if (r.status === "loading" || s.status === "loading") { el.replaceChildren(); return; }
    const pill = (txt, tone, tip) => { const p = el$("span", "pill", txt); if (tone) p.dataset.tone = tone; if (tip) p.title = tip; return p; };
    const kids = [];
    const last = r.status === "ok" && r.data[0] ? r.data[0].last_data || r.data[0].last_run : null;
    kids.push(pill(last ? "Prices from " + U.when(last) + " (" + U.ago(last) + ")" : "No run yet", last && Date.now() - last > 6 * 3600e3 ? "down" : "up", "When Blizzard's prices last changed"));
    const upd = dash.updatingTo ? dash.updatingTo() : 0;
    if (upd) kids.push(pill("Loading prices from " + U.when(upd) + "…", "up", "Newer prices are being downloaded; the page updates by itself when they are in"));
    const SC = D("scan_saved"), sc = SC.status === "ok" && SC.data[0] ? SC.data[0] : null;
    if (sc) kids.push(pill((sc.t > (last || 0) ? "Using your AH scan from " : "Your AH scan (older, not used) from ") + U.when(sc.t) + " (" + U.ago(sc.t) + ")", sc.t > (last || 0) ? "up" : "",
      "Prices from the Scan AH button in the addon. The newest of your scan, your AH searches (addon 0.5.7) and Blizzard's prices is used for every Lowest now; history, averages and sales estimates always come from Blizzard's snapshots."));
    const GC = D("gold_check");   // only once a game file is read
    if (GC.status === "ok" && GC.data.length) {
      const bad = GC.data.filter((r) => r.warn), b = el$("button", "pill", bad.length ? "⚠ Gold check: " + bad.length + " to look at" : "✓ Trades match your gold");
      b.type = "button"; b.dataset.tone = bad.length ? "down" : "up"; b.title = bad.length ? bad.map((r) => r.label).join("\n") : "Info, Inputs, Gold check";
      b.onclick = () => { openTab("info"); openSub("inputs"); const f = document.getElementById("h-gcheck"); f.open = true; f.scrollIntoView({ block: "start" }); };
      kids.push(b);
    } else if (GC.status === "error") kids.push(pill("Gold check failed to load", "down"));
    el.replaceChildren(...kids);
  });
  const okMark = (warn, tip) => { const s = el$("span", "", warn ? "⚠ Look" : "✓"); s.dataset.tone = warn ? "down" : "up"; if (tip) s.title = tip; return s; };
  dash.draw("gcheck_rows", (tb) => {
    if (!ready(tb, ["gold_check"])) return;
    const rows = rowsOf("gold_check"), count = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + U.num(Math.abs(v));
    const TIP = {
      fund: () => "Everything paid in, bought, sold and posted against the gold the character has. Should match to the copper, apart from mail postage",
      own: (r) => "Recorded trades against how much your gold changed. The difference is quests, loot, repairs, training and trades not recorded. Warns at 50g or more in one day" + (r.days.length ? ": " + r.days.join(", ") : ""),
      page: (r) => "Trades in your game file against the trades this page counts" + (r.value ? "\nDifference in gold: " + U.coinText(Math.abs(r.value)) : "") + (r.repeats ? "\n" + U.num(r.repeats) + " repeats saved by older addon versions are left out" : ""),
      lists: () => "Everything posted should be sold, returned or still listed",
    };
    tb.replaceChildren(...rows.map((r) => {
      const l = el$("span", "", r.label), g = r.unit === "gold"; l.title = TIP[r.id](r);
      return tr(r.id, [l, r.want == null ? "—" : g ? (r.id === "own" ? goldS(r.want) : gold(r.want)) : U.num(r.want), r.have == null ? "—" : g ? (r.id === "own" ? goldS(r.have) : gold(r.have)) : U.num(r.have),
        g ? (r.diff ? goldS(r.diff) : "0c") : r.unit === "items" ? U.num(r.diff) + (r.diff === 1 ? " item" : " items") : count(r.diff), okMark(r.warn, TIP[r.id](r))]);
    }));
  });
  dash.draw("lcheck_rows", (tb) => {
    if (!ready(tb, ["listing_check"])) return;
    const all = rowsOf("listing_check"), cls = new Map(rowsOf("holdings_all").map((c) => [c.char, c.cls]));
    const rows = tv("lchk", all, [(r) => r.item, (r) => r.char, (r) => r.posted, (r) => r.sold, (r) => r.back, (r) => r.listed, (r) => r.diff, (r) => r.value, (r) => r.last, (r) => r.why], (r) => r.item);
    if (!rows.length) { tb.replaceChildren(tr("none", [el$("span", "muted", "All listings add up."), "", "", "", "", "", "", "", "", ""])); return; }
    const sg = (v) => (v > 0 ? "+" : "−") + U.num(Math.abs(v)), T = TV.lchk.rows, sum = (k) => sumOf(T, (r) => r[k]);
    tb.replaceChildren(...rows.map((r) => tr(r.key, [nameCell(r.item, r.id), whoNode(r.char, cls.get(r.char)), U.num(r.posted), U.num(r.sold), U.num(r.back), U.num(r.listed), sg(r.diff), U.coin(Math.abs(r.value), { trim: true }), U.when(r.last), r.why], r.id)));
    tb.append(totRow(["Total (" + T.length + " items)", "", U.num(sum("posted")), U.num(sum("sold")), U.num(sum("back")), U.num(sum("listed")), sum("diff") ? sg(sum("diff")) : "0", U.coin(sumOf(T, (r) => Math.abs(r.value)), { trim: true }), "", ""]));
  });
  dash.draw("unnamed_rows", (tb) => {
    if (!ready(tb, ["unnamed"])) return;
    const rows = rowsOf("unnamed").slice(0, 100);
    tb.replaceChildren(...rows.map((r) => tr(String(r.id), [String(r.id), r.min ? U.coin(r.min) : "—", U.num(r.n), U.num(r.qty)])));
    if (rows.length) tb.append(totRow(["Total (" + rowsOf("unnamed").length + " items)", "", U.num(sumOf(rowsOf("unnamed"), (r) => r.n)), U.num(sumOf(rowsOf("unnamed"), (r) => r.qty))]));
  });
  dash.draw("unnamed_note", (el) => {
    if (!ready(el, ["unnamed"])) return;
    const n = rowsOf("unnamed").length;
    el.textContent = n ? n + " items without a name yet." : "";
  });
  stat("i_lastrun", "runs_summary", "last_run", (v) => U.when(v));
  stat("i_lastdata", "runs_summary", "last_data", (v) => U.when(v));
  stat("i_runs", "runs_summary", "runs", (v) => String(v));
  stat("i_snaps", "runs_summary", "snapshots", (v) => String(v));
  stat("i_failed", "runs_summary", "failed", (v) => String(v));
  dash.draw("i_ago", (el) => { const d = D("runs_summary"); el.textContent = d.status === "ok" && d.data[0] ? "(" + U.ago(d.data[0].last_run) + ")" : ""; });
  setInterval(() => dash.draw("i_ago"), 60000);

  // ---------- totals rows ----------
  const sumOf = (rows, f) => rows.reduce((s, r) => s + (f(r) || 0), 0);
  const totRow = (cells) => { const r = el$("tr", "totrow"); cells.forEach((c) => { const td = el$("td"); if (c instanceof Node) td.append(c); else td.textContent = c == null ? "" : c; r.append(td); }); return r; };
  const gold = (v) => U.coin(v, { trim: true }), goldS = (v) => U.coin(v, { signed: true, tone: true, trim: true });
  // ---------- portfolio tiles: Net Worth and Profit choose which columns the positions table under them shows ----------
  WOW.tile = "worth";
  const setView = () => {
    document.querySelectorAll('table[data-tv="pos"]').forEach((t) => { t.classList.toggle("view-worth", WOW.tile !== "after"); t.classList.toggle("view-profit", WOW.tile === "after"); });
    document.querySelectorAll("[data-tile]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.tile === WOW.tile)));
  };
  document.querySelectorAll("[data-tile]").forEach((b) => b.addEventListener("click", () => {
    WOW.tile = b.dataset.tile; setView();
    ["ledger_rows", "pos_title", "pos_note"].forEach((n) => dash.draw(n));
  }));
  setView();
  document.querySelectorAll("[data-goto]").forEach((b) => b.addEventListener("click", () => { const [t, s] = b.dataset.goto.split(":"); openTab(t); if (s) openSub(s); }));
  const scopeSel = document.getElementById("pfscope");
  if (scopeSel) scopeSel.addEventListener("change", () => {
    WOW.pfScope = scopeSel.value;
    ["s_value", "s_profit", "s_iftoday", "s_split", "pos_note", "ledger_rows", "purch_rows", "mylist_rows", "ch_pie", "ch_pl", "ch_pfseries", "pfchips", "pos_chips", "hold_pick"].forEach((n) => dash.draw(n));
  });
  document.querySelectorAll("[data-pfscope]").forEach((b) => b.addEventListener("click", () => {
    WOW.pfScope = b.dataset.pfscope;
    document.querySelectorAll("[data-pfscope]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    ["s_value", "s_profit", "s_iftoday", "pos_note", "ledger_rows", "purch_rows", "mylist_rows", "ch_pie", "ch_pl", "ch_pfseries", "pfchips", "pos_chips", "hold_pick"].forEach((n) => dash.draw(n));
  }));
  const share = (v, tot) => (tot > 0 ? U.pct(v / tot) : "—");
  dash.draw("pos_title", (el) => { el.textContent = WOW.tile === "after" ? "Profit" : "Net Worth"; });
  dash.draw("pos_note", (el) => {
    if (!ready(el, ["portfolio"])) return;
    const P = rowsS("portfolio")[0];
    if (!P) { el.replaceChildren(); return; }
    if (WOW.tile === "after") el.replaceChildren();
    else el.replaceChildren(document.createTextNode("What you hold, at each item's lowest buyout, before the 5% auction cut. After the cut: "), U.coin(Math.round(P.after_cut + P.invested), { trim: false }), document.createTextNode("."));
  });

  // ---------- portfolio ----------
  // positions table, 27 columns in the header's order (index.html); which ones each tile shows is set by number in app.css, so renumber there when a column is added
  // break-even: the lowest price per unit whose payout after the 5% cut (round(p × 0.95), the site's cut rule) covers the avg buy price
  const breakEven = (avg) => { if (!(avg > 0)) return null; let p = Math.ceil(avg / 0.95); while (p > 1 && Math.round((p - 1) * 0.95) >= avg) p--; while (Math.round(p * 0.95) < avg) p++; return p; };
  const beCell = (be, low) => {
    if (be == null) return "—";
    const w = el$("span", "be", ""); w.append(U.coin(be));
    if (low != null) w.dataset.tone = low >= be ? "up" : "down";
    w.querySelectorAll("[title]").forEach((e) => e.removeAttribute("title"));
    w.title = "Lowest price per unit that gets back your avg buy price after the 5% cut (the deposit comes back when it sells)" + (low != null ? "\nLowest now " + U.coinText(low) + (low >= be ? ": " + U.coinText(low - be) + " above" : ": " + U.coinText(be - low) + " below") : "\nNo listings now");
    return w;
  };
  GSUM.pos = (rows) => {
    const tot = (rowsS("portfolio")[0] || {}).value || 0, ur = sumOf(rows, (r) => r.unreal || 0), hc = sumOf(rows, (r) => (r.qty > 0 ? r.cost || 0 : 0)), cost = sumOf(rows, (r) => r.paid || 0);
    return ["Total", U.num(sumOf(rows, (r) => r.qty)), "", "", "", "", gold(cost), U.num(sumOf(rows, (r) => r.sold || 0)), "", gold(sumOf(rows, (r) => r.revenue || 0)), gold(sumOf(rows, (r) => r.value)), share(sumOf(rows, (r) => r.value), tot), gold(sumOf(rows, (r) => r.afterT)),
      "", gold(sumOf(rows, (r) => r.vendor_value)), goldS(sumOf(rows, (r) => r.real || 0)), goldS(ur), hc > 0 ? pctNode(ur / hc) : "—", "", "", "",
      U.num(sumOf(rows, (r) => r.collected)), "", "", gold(sumOf(rows, (r) => r.real_total)), "", ""];
  };
  const PLACES = ["bags", "bank", "mail", "AH", "equipped"];
  // the game's own class colours (shaman a little lighter, so it reads on navy); no class = warband bank
  const CLSCOL = { 1: "#c69b6d", 2: "#f48cba", 3: "#aad372", 4: "#fff468", 5: "#ffffff", 6: "#e0485c", 7: "#3d94ff", 8: "#3fc7eb", 9: "#9c9df5", 10: "#00ff98", 11: "#ff7c0a", 12: "#b85be0", 13: "#3fae9b" };
  const shortName = (c) => String(c).replace(/-[^-]+$/, "");
  const whoNode = (char, cls) => { const n = el$("span", "who", shortName(char)); n.style.color = CLSCOL[cls] || "#abbcd3"; return n; };
  const holders = (src) => {
    const m = new Map();
    for (const c of rowsOf(src || "holdings_tradeable")) for (const [k, v] of Object.entries(c.items || {})) {
      const id = Number(k), n = v.reduce((a, b) => a + b, 0); if (!n) continue;
      if (!m.has(id)) m.set(id, []);
      m.get(id).push({ who: shortName(c.char), cls: c.cls, n: n, where: v.filter(Boolean).length === 1 ? PLACES[v.findIndex(Boolean)] : v.map((q, i) => (q ? U.num(q) + " " + PLACES[i] : "")).filter(Boolean).join(" · ") });
    }
    m.forEach((a) => a.sort((x, y) => y.n - x.n));
    return m;
  };
  // who holds an item, one line per character: [{who, cls, n, where}] (empty when nobody does or the game file isn't read yet).
  // Your own characters and the joint fund's character are always two separate lists
  const ownersOf = (id) => holders().get(id) || [];
  const fundOwnersOf = (id) => holders("fund_hold").get(id) || [];
  const fundName = () => (rowsOf("fund_saved").find((r) => r.kind === "meta") || {}).name || "Fund";
  const unitsOf = (list) => list.reduce((a, x) => a + x.n, 0);
  const ownerLine = (x) => x.who + ": " + U.num(x.n) + " (" + x.where + ")";
  // plain text, only for dropdown options (the browser can't show anything else there)
  const itemTitle = (id) => [catMap().size ? catText(id) : ""].concat(ownersOf(id).map(ownerLine), fundOwnersOf(id).map((x) => fundName() + " – " + ownerLine(x))).filter(Boolean).join("\n");
  // one line per character: name in class colour, units, where they are
  const ownerList = (list) => {
    const t = el$("div", "owners");
    for (const x of list) t.append(whoNode(x.who, x.cls), el$("b", "", U.num(x.n)), el$("span", "where", x.where));
    return t;
  };
  // the tooltip's blocks: yours first, the fund's under its own striped heading
  const ownerBlocks = (id) => [["Yours", ownersOf(id), ""], [fundName(), fundOwnersOf(id), " fund"]].filter((g) => g[1].length).map(([name, list, cls]) => {
    const d = el$("div", "tsec" + cls), h = el$("div", "thead");
    h.append(el$("span", "", name), el$("b", "", U.num(unitsOf(list)))); d.append(h, ownerList(list)); return d;
  });
  const sourceOf = (r) => {
    const f = (D("item_flows").status === "ok" ? rowsOf("item_flows") : []).find((x) => x.id === r.id) || {};
    const b = r.bought || 0, made = f.made || 0, dm = f.dmade || 0, coll = Math.max(0, (r.collected || 0) - made - dm);
    const parts = [[b, "bought"], [made, "crafted"], [dm, "disenchanted"], [coll, "collected"]].filter((p) => p[0] > 0);
    const kind = parts.length > 1 ? "mixed" : !parts.length ? "collected" : parts[0][1];
    return { kind: kind, label: { bought: "Bought", crafted: "Crafted", disenchanted: "Disenchanted", collected: "Collected", mixed: "Mixed" }[kind], tip: parts.map((p) => U.num(p[0]) + " " + p[1]).join(" · ") || "No purchases recorded" };
  };
  const srcBadge = (r) => { const s = sourceOf(r), b = el$("span", "src src-" + s.kind, s.label); b.title = s.tip; return b; };
  dash.draw("s_split", (el) => {
    if (!ready(el, ["ledger_pl"])) return;
    const L = rowsOf("ledger_pl").filter((r) => catOk(r.id));
    const b = L.reduce((a, r) => a + (r.real_b || 0), 0), c = L.reduce((a, r) => a + (r.real_c || 0), 0);
    if (WOW.pfScope !== "total" || (!b && !c)) { el.replaceChildren(); return; }
    el.replaceChildren("bought ", U.coin(b, { signed: true, tone: true, trim: true }), " · crafted & collected ", U.coin(c, { signed: true, tone: true, trim: true }));
  });
  dash.draw("ledger_rows", (tb) => {
    if (!ready(tb, ["ledger_pl", "advice", "latest", "trends", "portfolio"])) return;
    const Lm = new Map(rowsOf("latest").map((r) => [r.id, r])), Tm = new Map(rowsOf("trends").map((r) => [r.id, r])), Am = new Map(rowsOf("advice").map((r) => [r.id, r]));
    const tot = (rowsS("portfolio")[0] || {}).value || 0;
    const base = rowsS("ledger_pl").filter((r) => r.qty > 0 || (WOW.tile === "after" && (r.sold > 0 || r.paid > 0))).map((r) => {   // Net Worth: only what you hold; Profit: also sold or used-up items   // everything held, sold or paid for (bought and used up too, so the totals match the Profit tile), with worth, profit, the hold-or-sell read and the realistic sale value
      const L = Lm.get(r.id), T = Tm.get(r.id) || {}, A = Am.get(r.id), vend = r.vendor || 0, held = r.qty > 0 && r.value != null;
      const listAt = L ? Math.max(1, L.min - 1) : null, net = listAt ? Math.round(listAt * 0.95) : 0, useV = vend > net, each = useV ? vend : net;
      const days = T.sold_day > 0 && r.qty > 0 ? r.qty / T.sold_day : null;
      const note = !(r.qty > 0) ? (r.sold > 0 ? "All sold" : "None left") : !L ? (vend ? "No listings. Vendor pays " + U.coinText(vend) + " each" : "No listings") : useV ? "A vendor pays more" : days == null ? "Sales speed unknown yet" : days > 7 ? "Slow: more than a week of market sales" : days > 2 ? "Sells over several days" : "Should sell quickly";
      const afterT = held ? Math.round(r.value * 0.95) : null, pt = (r.real || 0) + (r.unreal || 0);   // Realized + Unrealized (= sales minus everything paid, plus what you hold sold today)
      return Object.assign({}, r, { value: held ? r.value : null, share: held && tot ? r.value / tot : null, afterT: afterT, pt: pt, ur_pct: r.qty > 0 && r.cost > 0 ? r.unreal / r.cost : null, be: r.qty > 0 ? breakEven(r.avg) : null,
        dev7: A ? A.dev7 : null, chg24: A ? A.chg24 : null, advice: A ? A.advice : "", short: A ? A.short || A.advice : "", tone: A ? A.tone : "", list_at: r.qty > 0 ? listAt : null, each: r.qty > 0 ? each || null : null, real_total: each && r.qty > 0 ? each * r.qty : 0, days: days, note: note });
    });
    // without a column sort, the biggest come first (by worth, or by realized + unrealized in the Profit view); the category groups follow that order
    const key = WOW.tile === "after" ? (r) => r.pt : (r) => (r.value == null ? -1 : r.value);
    base.sort((a, b) => key(b) - key(a));
    const rows = tv("pos", base, [(r) => r.item, (r) => r.qty, (r) => r.avg, (r) => r.price, (r) => r.med, (r) => r.be, (r) => r.paid, (r) => r.sold, (r) => (r.sold > 0 ? r.avg_sale : null), (r) => r.revenue, (r) => r.value, (r) => r.share, (r) => r.afterT, (r) => r.vendor, (r) => r.vendor_value,
      (r) => (r.sold > 0 || r.paid > 0 || r.dep > 0 ? r.real : null), (r) => (r.qty > 0 ? r.unreal : null), (r) => r.ur_pct, (r) => r.dev7, (r) => r.chg24, (r) => r.advice, (r) => r.collected, (r) => r.list_at, (r) => r.each, (r) => r.real_total, (r) => r.days, (r) => r.note], (r) => r.item);
    const cn = (v, o) => (v == null ? "—" : U.coin(v, o));
    const qtyCell = (r) => {
      if (!(r.qty > 0)) return el$("span", "muted", r.sold > 0 ? "0 (sold)" : "0 (used)");
      const s = el$("span", "qtyh", U.num(r.qty)); s.dataset.tip = r.id;
      return s;
    };
    tb.replaceChildren(...rows.map((r) => reg(r, tr(r.item, [(() => { const c = nameCell(r.item, r.id); c.append(" ", srcBadge(r)); return c; })(), qtyCell(r), cn(r.avg), r.price == null ? "no listings" : U.coin(r.price), cn(r.med), beCell(r.be, r.price), U.coin(r.paid || 0), r.sold > 0 ? U.num(r.sold) : "—", r.sold > 0 ? cn(r.avg_sale) : "—", r.revenue ? U.coin(r.revenue) : "—",
      cn(r.value), r.share == null ? "—" : U.pct(r.share), cn(r.afterT), cn(r.vendor), cn(r.vendor_value), r.sold > 0 || r.paid > 0 || r.dep > 0 ? (() => { const c = U.coin(r.real, { signed: true, tone: true }); if (r.dep > 0) { const w = el$("span", "", ""); w.append(c); w.title = "Includes " + U.coinText(r.dep) + " in deposits lost on listings that expired or were cancelled"; return w; } return c; })() : "—", r.qty > 0 ? U.coin(r.unreal, { signed: true, tone: true }) : "—", r.ur_pct == null ? "—" : pctNode(r.ur_pct),
      devCell(r.id, r.dev7), r.chg24 == null ? "—" : pctNode(r.chg24), r.advice && r.qty > 0 ? (() => { const s = tn(r.short, r.tone === "flat" ? "" : r.tone); s.title = r.advice; s.className = "why"; return s; })() : "—",
      r.collected ? U.num(r.collected) : "—", cn(r.list_at), cn(r.each), r.each ? U.coin(r.real_total) : "—", r.days == null ? "—" : U.num(r.days, 1), r.note], r.id))));
    if (rows.length) tb.append(totRow(GSUM.pos(TV.pos.rows)));
  });
  dash.draw("ledger_note", (el) => {
    const d = D("ledger_pl");
    el.textContent = d.status === "error" ? "The ledger failed to load." : d.status === "ok" && !d.data.length ? (window.GAMEFILE && !GAMEFILE.loaded() ? "Connect your game file at the top of the page to see what you hold." : "No purchases recorded yet. They arrive from the game by themselves.") : d.status === "ok" && !d.data.some((r) => r.qty > 0) ? "Nothing held right now. Sold items are listed under Realized." : "";
  });
  GSUM.purch = (rows) => ["Total", U.num(sumOf(rows, (r) => r.bought)), "", gold(sumOf(rows, (r) => r.paid)), "", U.num(sumOf(rows, (r) => r.qty)), ""];
  // My listings: what you posted vs what sold and what came back
  // a deposit cell: the amount (red when lost), "?" when some deposits are unknown (posted before addon v0.5.8 and no sale mail to learn from)
  const depCell = (v, unk, lost, n) => {
    if (!v && !unk) return "—";
    const w = el$("span", "", ""); if (v) w.append(U.coin(lost ? -v : v, lost ? { signed: true, tone: true } : {})); if (unk) w.append(el$("span", "muted", (v ? " + " : "") + "? × " + U.num(unk)));
    w.title = lost ? "Lost on listings that expired or were cancelled" + (unk ? "; " + U.num(unk) + " unit(s) with an unknown deposit (posted before addon v0.5.8)" : "")
      : "Deposit on " + U.num(n || 0) + " unit(s) on the AH now: lost if they expire or you cancel, back if they sell" + (unk ? "; " + U.num(unk) + " unit(s) with an unknown deposit" : "");
    return w;
  };
  GSUM.mylist = (rows) => ["Total", U.num(sumOf(rows, (r) => r.posted)), "", U.num(sumOf(rows, (r) => r.sold)), "", U.num(sumOf(rows, (r) => r.back)), "", "",
    depCell(sumOf(rows, (r) => r.dep_lost), sumOf(rows, (r) => r.dep_unk), true), depCell(sumOf(rows, (r) => r.dep_risk), sumOf(rows, (r) => r.dep_risk_unk), false, sumOf(rows, (r) => r.dep_risk_n))];
  dash.draw("mylist_rows", (tb) => {
    if (!ready(tb, ["my_listings", "latest", "deposits_saved"])) return;
    const low = new Map(rowsOf("latest").map((r) => [r.id, r.min]));
    const rows = tv("mylist", rowsS("my_listings"), [(r) => r.item, (r) => r.posted, (r) => r.avg_post, (r) => r.sold, (r) => r.avg_sold, (r) => r.back, (r) => r.avg_back, (r) => r.rate, (r) => r.dep_lost, (r) => r.dep_risk], (r) => r.item);
    const pctTone = (v) => { const s = el$("span", "", v == null ? "—" : U.pct(v)); if (v != null) s.dataset.tone = v >= 0.5 ? "up" : "down"; return s; };
    tb.replaceChildren(...rows.map((r) => {
      const now = low.get(r.id), lp = el$("span", "", r.avg_post == null ? "—" : ""); if (r.avg_post != null) lp.append(U.coin(r.avg_post));
      if (r.avg_post != null && now) lp.title = "Lowest on the AH now: " + U.coinText(now);
      return reg(r, tr(r.item, [nameCell(r.item, r.id), U.num(r.posted), lp, U.num(r.sold), r.avg_sold == null ? "—" : U.coin(r.avg_sold), r.back ? U.num(r.back) : "—", r.avg_back == null ? "—" : U.coin(r.avg_back), pctTone(r.rate), depCell(r.dep_lost, r.dep_unk, true), depCell(r.dep_risk, r.dep_risk_unk, false, r.dep_risk_n)], r.id));
    }));
    if (rows.length) tb.append(totRow(GSUM.mylist(TV.mylist.rows)));
    else tb.replaceChildren(tr("none", [el$("span", "muted", "Nothing posted yet."), "", "", "", "", "", "", "", "", ""]));
  });
  dash.draw("purch_rows", (tb) => {
    if (!ready(tb, ["ledger_pl", "ledger_all"])) return;
    const last = new Map();
    for (const l of rowsOf("ledger_all")) if (l.how === "bought" && (!last.has(l.id) || l.date > last.get(l.id))) last.set(l.id, l.date);
    const fl = new Map(rowsOf("item_flows").map((f) => [f.id, f]));
    const sold = new Map(rowsOf("ledger_all").filter((l) => l.how === "sold").reduce((m, l) => m.set(l.id, (m.get(l.id) || 0) + l.qty), new Map()));
    // where the units you no longer hold went: sold on the AH, vendored, used in crafting, used up, traded (addon v0.5.0 on)
    const went = (r) => { const f = fl.get(r.id) || {}, parts = [["sold", sold.get(r.id)], ["vendored", f.vendored], ["crafted", f.crafted], ["disenchanted", f.disenchanted], ["used", f.used], ["traded", f.traded], ["guild bank", f.guildbank]].filter((p) => p[1] > 0); return parts.map((p) => U.num(p[1]) + " " + p[0]).join(" · "); };
    const rows = tv("purch", rowsS("ledger_pl").filter((r) => r.bought > 0).map((r) => Object.assign({}, r, { last: last.get(r.id) || "", went: went(r) })), [(r) => r.item, (r) => r.bought, (r) => r.avg, (r) => r.paid, (r) => r.last, (r) => r.qty, (r) => r.went], (r) => r.item);
    tb.replaceChildren(...rows.map((r) => reg(r, tr(r.item, [nameCell(r.item, r.id), U.num(r.bought), U.coin(r.avg), U.coin(r.paid), r.last || "—", U.num(r.qty), r.went ? el$("span", "sm", r.went) : el$("span", "muted", "—")], r.id))));
    if (rows.length) tb.append(totRow(GSUM.purch(TV.purch.rows)));
  });
  WOW.pieMode = "money";
  document.querySelectorAll("[data-piemode]").forEach((b) => b.addEventListener("click", () => {
    WOW.pieMode = b.dataset.piemode;
    document.querySelectorAll("[data-piemode]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    dash.draw("ch_pie");
  }));
  dash.draw("ch_pie", (el) => {
    if (!ready(el, ["ledger_pl"])) return;
    const bycat = WOW.pieMode === "cat", units = WOW.pieMode === "units", key = units ? "qty" : "cost";
    let rows = rowsS("ledger_pl").filter((r) => (units ? r.qty > 0 : r.cost > 0));
    if (bycat) {   // one slice per class (or per type when a class is picked) instead of one per item
      const g = new Map();
      for (const r of rows) { const c = catMap().get(r.id), n = c ? (WOW.cat.cls && WOW.cat.cls !== "__none" ? c.sub || "Other" : c.cls) : NOCAT; const o = g.get(n) || { item: n, cost: 0, id: null }; o.cost += r.cost; g.set(n, o); }
      rows = [...g.values()];
    }
    rows.sort((a, b) => b[key] - a[key]);
    const top = rows.slice(0, 7), rest = rows.slice(7);
    const say = (v) => { const d = el$("div", "", units ? "Held: " + U.num(v) + " units" : "Invested: "); if (!units) d.append(U.coin(v, { trim: false })); return d; };
    const slices = top.map((r) => ({ id: r.id, label: r.item, v: r[key], tip: [el$("div", "", r.item), say(r[key])] }));
    // everything after the seven largest is added up into one grey slice; its tooltip says what is in it
    if (rest.length) { const v = rest.reduce((s, r) => s + r[key], 0), what = bycat ? "categories" : "items";
      slices.push({ label: "Other " + what + " (" + rest.length + ")", v: v, color: "#566074",
        tip: [el$("div", "", rest.length + " smaller " + what + " added up"), say(v), el$("div", "sm", rest.slice(0, 6).map((r) => r.item).join(", ") + (rest.length > 6 ? ", …" : ""))] }); }
    U.pie(el, slices, { onPick: (r) => { if (r.id != null) select(r.id, true); }, fmt: units ? U.num : U.short, aria: units ? "Share of the units you hold per item" : "Share of the money invested per item", empty: units ? "You hold nothing right now." : "Nothing bought yet. Items you collected cost nothing and are not shown here." });
  });
  // ---------- charts that start grouped by category and drill down: class, then type, then items ----------
  WOW.drill = {};
  function drillChart(el, name, rows, sp) {
    const st = WOW.drill[name] || (WOW.drill[name] = { cls: "", sub: "" });
    const info = (r) => { const c = catMap().get(r.id); return { cls: c ? c.cls : NOCAT, sub: c ? c.sub || "Other" : "" }; };
    const go = (cls, sub) => { WOW.drill[name] = { cls: cls, sub: sub }; dash.draw(name); };
    const crumb = el$("div", "drillbar"), mk = (t, fn, on) => { const b = el$("button", "chip" + (on ? " on" : ""), t); b.type = "button"; b.onclick = fn; return b; };
    crumb.append(mk("All categories", () => go("", ""), !st.cls));
    if (st.cls) crumb.append(mk(st.cls, () => go(st.cls, ""), !st.sub));
    if (st.sub) crumb.append(mk(st.sub, () => {}, true));
    const box = el$("div", "drillbox");
    if (sp.flat) el.replaceChildren(box); else el.replaceChildren(crumb, box);   // flat charts show the items straight away (the category bar still filters them)
    let level = sp.flat ? "item" : !st.cls ? "cls" : (!st.sub && st.cls !== NOCAT ? "sub" : "item");
    let pool = rows;
    if (st.cls) pool = pool.filter((r) => info(r).cls === st.cls);
    if (st.sub) pool = pool.filter((r) => info(r).sub === st.sub);
    if (level === "sub" && new Set(pool.map((r) => info(r).sub)).size < 2) level = "item";   // only one type: show its items straight away
    if (level === "item") {
      let list = pool.slice().sort((a, b) => sp.val(b) - sp.val(a));
      const c = sp.cap;
      if (c && list.length > c.top + c.bottom) list = c.bottom ? list.slice(0, c.top).concat(list.slice(-c.bottom)) : list.slice(0, c.top);
      U.hbar(box, list.map((r) => ({ id: r.id, label: sp.label(r), v: sp.val(r), color: sp.color ? sp.color(sp.val(r)) : undefined, tip: sp.tip(r) })),
        { onPick: (r) => select(r.id, true), fmt: sp.fmt, signed: sp.signed, aria: sp.aria, empty: sp.empty });
      return;
    }
    const g = new Map();
    for (const r of pool) { const i = info(r), k = level === "cls" ? i.cls : i.sub || "Other"; const o = g.get(k) || { n: 0, v: 0 }; o.n++; o.v += sp.val(r); g.set(k, o); }
    const bars = [...g].map(([k, o]) => { const v = sp.agg === "avg" ? o.v / o.n : o.v; return { id: null, group: true, key: k, label: k + " (" + o.n + ")", v: v, color: sp.color ? sp.color(v) : undefined,
      tip: [el$("div", "", k), el$("div", "", o.n + (o.n === 1 ? " item" : " items") + ", " + (sp.agg === "avg" ? "average " : "total ") + sp.fmt(v)), el$("div", "sm", "Press to open")] }; })
      .sort((a, b) => b.v - a.v);
    U.hbar(box, bars, { onPick: (b) => go(level === "cls" ? b.key : st.cls, level === "cls" ? "" : b.key), fmt: sp.fmt, signed: sp.signed, aria: sp.aria + ", grouped by category. Press a bar to open it", empty: sp.empty });
  }
  dash.draw("ch_pl", (el) => {
    if (!ready(el, ["ledger_pl"])) return;
    const ur = (r) => r.unreal || 0, pp = (r) => (r.cost > 0 ? ur(r) / r.cost : null);
    drillChart(el, "ch_pl", rowsS("ledger_pl").filter((r) => r.qty > 0 && r.after != null), { val: ur, label: (r) => r.item, agg: "sum", cap: { top: 10, bottom: 10 }, fmt: signedShort, signed: true,
      tip: (r) => [el$("div", "", r.item), (() => { const d = el$("div", "", "Unrealized, after the 5% cut: "); d.append(U.coin(ur(r), { signed: true, tone: true, trim: true }), " ", pctNode(pp(r))); return d; })()],
      aria: "Unrealized gain or loss per item you hold, at today's lowest price after the 5% cut", empty: "No positions with a current price." });
  });
  WOW.pf = new Set(["total"]);
  WOW.pfOpen = false; WOW.pfFind = ""; WOW.pfRange = "all";
  const pfLabel = (items) => {
    const keys = [...WOW.pf], t = WOW.pf.has("total"), cats = keys.filter((k) => k[0] === "c" && k[1] === ":" || k[0] === "s" && k[1] === ":"), its = keys.filter((k) => k[0] === "i");
    const parts = [];
    if (t) parts.push("Total");
    if (cats.length === 1) parts.push(cats[0].slice(2).replace("|", " › ")); else if (cats.length) parts.push(cats.length + " categories");
    if (its.length === 1) { const f = items.find(([id]) => "i" + id === its[0]); parts.push(f ? f[1] : "1 item"); } else if (its.length) parts.push(its.length + " items");
    return parts.join(" + ") || "Nothing selected";
  };
  document.addEventListener("click", (e) => { if (WOW.pfOpen && !e.target.closest(".pfdd")) { WOW.pfOpen = false; const pn = document.querySelector(".pfdd .pfpanel"); if (pn) pn.hidden = true; const tg = document.querySelector(".pfdd .pftoggle"); if (tg) tg.setAttribute("aria-expanded", "false"); } });
  dash.draw("pfchips", (el) => {
    if (D("pf_items").status !== "ok" || D("ledger_pl").status !== "ok") return;
    const seen = new Map(), clsN = new Map(), subN = new Map();
    for (const r of rowsS("pf_items")) {
      if (seen.has(r.id)) continue;
      seen.set(r.id, r.item);
      const c = catMap().get(r.id), cls = c ? c.cls : NOCAT, sub = c ? c.sub || "Other" : "";
      clsN.set(cls, (clsN.get(cls) || 0) + 1);
      if (sub) subN.set(cls + "|" + sub, (subN.get(cls + "|" + sub) || 0) + 1);
    }
    const held = new Map(rowsS("ledger_pl").map((r) => [r.id, r.qty]));
    const items = [...seen].sort((x, y) => x[1].localeCompare(y[1]));
    const wrap = el$("div", "pfdd"), tg = el$("button", "btn pftoggle"); tg.type = "button"; tg.setAttribute("aria-expanded", String(WOW.pfOpen));
    const setTg = () => { tg.replaceChildren(el$("span", "lbl", "Show "), document.createTextNode(pfLabel(items) + " ▾")); };
    setTg();
    const panel = el$("div", "pfpanel"); panel.hidden = !WOW.pfOpen;
    const find = el$("input", "pffind"); find.type = "search"; find.placeholder = "Find an item or category"; find.value = WOW.pfFind; find.setAttribute("aria-label", "Find an item or category in this list"); find.autocomplete = "off";
    const bar = el$("div", "pfbar"), allB = el$("button", "btn sm", "Select all items"), noneB = el$("button", "btn sm", "Clear"); allB.type = noneB.type = "button"; bar.append(allB, noneB);
    const list = el$("div", "pflist");
    const rowEl = (key, label, icon, count, sub) => { const lb = el$("label", "pfrow" + (sub ? " pfsub" : "")), cb = el$("input"); cb.type = "checkbox"; cb.checked = WOW.pf.has(key); cb.dataset.k = key;
      lb.append(cb); if (icon) lb.append(icon); lb.append(el$("span", "pfname", label)); if (count != null) lb.append(el$("span", "pfcount", "(" + U.num(count) + ")")); lb.dataset.name = label; return lb; };
    const hdr = (t) => { const d = el$("div", "pfhead", t); d.dataset.name = "total"; return d; };
    list.append(rowEl("total", "Total", null, null));
    if (clsN.size && catMap().size) {
      list.append(hdr("Categories"));
      [...clsN].sort((a, b) => (a[0] === NOCAT) - (b[0] === NOCAT) || a[0].localeCompare(b[0])).forEach(([cls, n]) => {
        list.append(rowEl("c:" + cls, cls, null, n));
        [...subN].filter(([k]) => k.startsWith(cls + "|")).sort((a, b) => a[0].localeCompare(b[0])).forEach(([k, m]) => list.append(rowEl("s:" + k, k.split("|")[1], null, m, true)));
      });
    }
    const bought = new Set(rowsS("ledger_pl").filter((r) => r.bought > 0).map((r) => r.id));
    const inv = items.filter(([id]) => bought.has(id)), rest = items.filter(([id]) => !bought.has(id));
    if (inv.length) {
      list.append(hdr("Invested items"));
      const ia = rowEl("inv", "All invested items", null, inv.length); ia.querySelector("input").checked = inv.every(([id]) => WOW.pf.has("i" + id)); list.append(ia);
      list.append(...inv.map(([id, n]) => rowEl("i" + id, n, iconImg(id), held.get(id) || 0, true)));
    }
    list.append(hdr(inv.length ? "Other items" : "Items"));
    list.append(...rest.map(([id, n]) => rowEl("i" + id, n, iconImg(id), held.get(id) || 0)));
    const invAll = () => inv.length && inv.every(([id]) => WOW.pf.has("i" + id));
    const applyFind = () => { const hit = matcher(find.value); list.querySelectorAll(".pfrow").forEach((r) => { r.hidden = r.dataset.name !== "Total" && !hit(r.dataset.name); }); };
    const refresh = () => { list.querySelectorAll("input[data-k]").forEach((c) => { c.checked = c.dataset.k === "inv" ? invAll() : WOW.pf.has(c.dataset.k); }); setTg(); dash.draw("ch_pfseries"); };
    find.addEventListener("input", () => { WOW.pfFind = find.value; applyFind(); });
    list.addEventListener("change", (e) => {
      const c = e.target.closest("input[data-k]"); if (!c) return;
      if (c.dataset.k === "inv") inv.forEach(([id]) => (c.checked ? WOW.pf.add("i" + id) : WOW.pf.delete("i" + id)));   // all invested items at once
      else if (c.checked) WOW.pf.add(c.dataset.k); else WOW.pf.delete(c.dataset.k);
      refresh();
    });
    allB.onclick = () => { items.forEach(([id]) => WOW.pf.add("i" + id)); WOW.pf.add("total"); refresh(); };
    noneB.onclick = () => { WOW.pf.clear(); refresh(); };
    tg.onclick = () => { WOW.pfOpen = !WOW.pfOpen; panel.hidden = !WOW.pfOpen; tg.setAttribute("aria-expanded", String(WOW.pfOpen)); if (WOW.pfOpen) find.focus(); };
    panel.append(find, bar, list); wrap.append(tg, panel); el.replaceChildren(wrap); applyFind();
  });
  // Worth (value of your units) or Price vs paid (lowest price per unit against your average buy price, dashed)
  WOW.pfMode = "worth";
  document.querySelectorAll("[data-pfmode]").forEach((b) => b.addEventListener("click", () => {
    WOW.pfMode = b.dataset.pfmode;
    document.querySelectorAll("[data-pfmode]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    dash.draw("ch_pfseries");
  }));
  // one time range for every time chart: 24 h, week or all time (from the first snapshot or first purchase, whichever is older), always ending now
  const TIME_CHARTS = ["ch_pfseries", "chart", "chart_supply", "chart_sold", "chart_gap", "ch_profit", "ch_runs", "ch_dayext"];
  U.setDaily(() => WOW.pfRange !== "24h");   // Week and All time: one point per day (the day's average); 24 h: every snapshot
  U.setTimeDomain(() => {
    const t1 = Date.now(), H = 3600e3;
    if (WOW.pfRange === "24h") return [t1 - 24 * H, t1];
    if (WOW.pfRange === "week") return [t1 - 7 * 24 * H, t1];
    const sn = rowsOf("snaps"), L = rowsOf("ledger_all");
    let t0 = sn.length ? sn[0].t : t1 - 24 * H;
    if (L.length && L[0].date) t0 = Math.min(t0, new Date(L[0].date + "T00:00:00").getTime());
    return [t0, t1];
  });
  document.querySelectorAll("[data-pfrange]").forEach((b) => b.addEventListener("click", () => {
    WOW.pfRange = b.dataset.pfrange;
    document.querySelectorAll("[data-pfrange]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    TIME_CHARTS.forEach((n) => dash.draw(n));
  }));
  // one point per hour (last 24 h), per day (last week) or per day / month / year (all time): the last snapshot of each period
  // your purchases and sales of one item as chart markers: when, how many and the price per unit
  function tradeMarks(id, prefix) {
    const out = [];
    for (const l of rowsOf("ledger_all")) {
      if (l.id !== id || !(l.unit > 0) || !["bought", "sold", "vendored"].includes(l.how)) continue;
      const t = new Date(l.date + "T" + (l.time || "12:00") + ":00").getTime(), buy = l.how === "bought";
      out.push({ id: id, t: t, v: l.unit, color: buy ? "#f07a76" : "#5fcf93", legend: buy ? "Your purchases" : "Your sales",
        lines: [prefix + (buy ? "Bought " : l.how === "vendored" ? "Vendored " : "Sold ") + U.num(l.qty) + " × ", U.coin(l.unit, { trim: false }), (buy ? "" : " (received)") + " · " + l.date + (l.time ? " " + l.time : "")] });
    }
    return out;
  }
  // the same for the joint fund's trades (squares instead of diamonds), only in the Explorer
  function fundMarks(id) {
    const nm = fundName();
    return rowsOf("ledger_fund").filter((l) => Number(l.item_id) === id && l.unit > 0 && ["bought", "sold", "vendored"].includes(l.how)).map((l) => {
      const buy = l.how === "bought";
      return { id: id, t: new Date(l.date + "T" + (l.time || "12:00") + ":00").getTime(), v: l.unit, color: buy ? "#f07a76" : "#5fcf93", shape: "square", legend: nm + (buy ? " purchases" : " sales"),
        lines: [nm + (buy ? " bought " : l.how === "vendored" ? " vendored " : " sold ") + U.num(l.qty) + " × ", U.coin(l.unit, { trim: false }), (buy ? "" : " (received)") + " · " + l.date + (l.time ? " " + l.time : "")] };
    });
  }
  function pfBuckets(times) {
    const tN = times[times.length - 1], H = 3600e3, D1 = 24 * H;
    let from = -Infinity, unit = "day";
    if (WOW.pfRange === "24h") { from = tN - D1; unit = "hour"; }
    else if (WOW.pfRange === "week") { from = tN - 7 * D1; unit = "day"; }
    else { const span = tN - times[0]; unit = span <= 120 * D1 ? "day" : span <= 3 * 365 * D1 ? "month" : "year"; }
    const key = (t) => { const d = new Date(t), y = d.getFullYear(), m = d.getMonth(), dd = d.getDate();
      return unit === "hour" ? y + "-" + m + "-" + dd + "-" + d.getHours() : unit === "day" ? y + "-" + m + "-" + dd : unit === "month" ? y + "-" + m : String(y); };
    const last = new Map();
    if (unit === "day") return { keep: new Set(times.filter((t) => t >= from)), unit: unit };   // the chart averages each day itself
    for (const t of times) if (t >= from) last.set(key(t), t);   // times are ascending, so the last one wins
    return { keep: new Set(last.values()), unit: unit };
  }
  dash.draw("ch_pfseries", (el) => {
    if (!ready(el, ["pf_items", "ledger_pl"])) return;
    const all = rowsS("pf_items"), PL = rowsS("ledger_pl"), unit = WOW.pfMode === "unit";
    const allTimes = [...new Set(all.map((r) => r.t))].sort((x, y) => x - y);
    if (allTimes.length < 2) return U.empty(el, "Needs at least two snapshots. The value of what you hold, or held, will be drawn here as the data grows.");
    if (!WOW.pf.size) return U.empty(el, "Pick Total, a category or one or more items in the list above.");
    const bk = pfBuckets(allTimes), rows = all.filter((r) => bk.keep.has(r.t));
    const times = allTimes.filter((t) => bk.keep.has(t));
    if (times.length < 2) return U.empty(el, "Not enough snapshots in this period yet. Try a longer period.");
    // sums per series key and time
    const acc = new Map();   // key -> Map(t -> {v, q, n})
    // in Price vs paid, only the bought share of each item counts, so the market line and "paid" cover the same units
    const FB = unit ? new Map(PL.map((r) => [r.id, r.fb || 0])) : null;
    const add = (k, r) => { let m = acc.get(k); if (!m) acc.set(k, m = new Map()); let o = m.get(r.t); if (!o) m.set(r.t, o = { v: 0, q: 0, n: 0, pq: 0 });
      const f = unit ? FB.get(r.id) || 0 : 1; if (unit && !f) return;
      if (r.value != null) { o.v += r.value * f; o.n++; o.pq += r.qty * f; } o.q += r.qty * f; };
    const wantTotal = WOW.pf.has("total"), wantCls = new Set(), wantSub = new Set(), wantItem = new Set();
    for (const k of WOW.pf) { if (k.startsWith("c:")) wantCls.add(k.slice(2)); else if (k.startsWith("s:")) wantSub.add(k.slice(2)); else if (k[0] === "i") wantItem.add(+k.slice(1)); }
    const names = new Map();
    for (const r of rows) {
      names.set(r.id, r.item);
      const c = catMap().get(r.id), cls = c ? c.cls : NOCAT, sub = c ? c.sub || "Other" : "";
      if (wantTotal) add("total", r);
      if (wantCls.has(cls)) add("c:" + cls, r);
      if (sub && wantSub.has(cls + "|" + sub)) add("s:" + cls + "|" + sub, r);
      if (wantItem.has(r.id)) add("i" + r.id, r);
    }
    const toPts = (k) => { const m = acc.get(k); if (!m) return []; const pts = []; for (const t of times) { const o = m.get(t); if (o && o.n) pts.push({ t: t, v: unit ? o.v / Math.max(1, o.pq) : o.v, q: o.q, pq: o.pq, one: k[0] === "i" }); } return pts; };
    // hover: how many units the point covers and the price per unit (each for one item; the average per unit for Total and categories)
    const tipextra = (p) => {
      if (!(p.q > 0)) return null;
      const n = Math.round(p.q), out = ["  · " + U.num(n) + (unit ? (n === 1 ? " bought unit held" : " bought units held") : n === 1 ? " unit" : " units")];
      if (!unit && p.pq > 0) out.push(" at ", U.coin(Math.round(p.v / p.pq), { trim: false }), p.one ? " each" : " avg per unit");   // in Price vs paid the value already is per unit
      return out;
    };
    // per unit this is the avg buy price: what you paid divided by the bought units you still hold (collected units left out)
    const paidFor = (test) => { const h = PL.filter((r) => r.qty > 0 && test(r)), cost = h.reduce((s, r) => s + r.cost, 0), q = h.reduce((s, r) => s + (r.held_b || 0), 0); return cost > 0 ? (unit ? (q > 0 ? cost / q : null) : cost) : null; };
    const clsOf = (r) => { const c = catMap().get(r.id); return c ? c.cls : NOCAT; }, subOf = (r) => { const c = catMap().get(r.id); return c ? c.cls + "|" + (c.sub || "Other") : ""; };
    const series = [], refs = [], avgOf = new Map();
    let ci = 0; const nextCol = () => U.pal[ci++ % U.pal.length];
    // legend and table show the name only; the hover says what each line is (Lowest now / Bought for, Worth / Paid in total)
    const push = (label, tips, k, color, paid, id) => {
      const ser = { id: id, label: label, tip: tips[0], color: color, pts: toPts(k), paid: paid, pair: paid != null, legendTip: paid != null ? "Solid: " + tips[0].replace(/^.*: /, "") + " · dashed: " + tips[1].replace(/^.*: /, "") : null }; series.push(ser);
      if (paid != null) { refs.push({ label: tips[1], tip: tips[1], legend: false, v: paid, color: color, tag: unit ? "Paid " + U.coinText(Math.round(paid)) : null }); avgOf.set(label, paid); }
    };
    const single = (wantTotal ? 1 : 0) + wantCls.size + wantSub.size + wantItem.size === 1;
    const names2 = (nm) => unit ? [single ? "Lowest now" : nm + ": lowest now", single ? "Bought for (average)" : nm + ": bought for (average)"] : [single ? "Worth" : nm + ": worth", single ? "Paid in total" : nm + ": paid in total"];
    if (wantTotal) { const pd = paidFor(() => true), t2 = names2("Total"); if (unit && single) t2[0] = "Lowest now (average per bought unit)"; push("Total", t2, "total", nextCol(), pd); }
    [...wantCls].sort().forEach((c) => { const pd = paidFor((r) => clsOf(r) === c); push(c, names2(c), "c:" + c, nextCol(), pd); });
    [...wantSub].sort().forEach((sk) => { const pd = paidFor((r) => subOf(r) === sk), nm = sk.replace("|", " › "); push(nm, names2(nm), "s:" + sk, nextCol(), pd); });
    const marks = [];
    [...wantItem].map((id) => [id, names.get(id) || "Item " + id]).sort((x, y) => x[1].localeCompare(y[1])).forEach(([id, nm]) => {
      const p = PL.find((r) => r.id === id);
      const pd = p && p.qty > 0 ? (unit ? p.avg : p.cost > 0 ? p.cost : null) : null;
      const col = nextCol();
      push(nm, names2(nm), "i" + id, col, pd, id);
      const ser = series[series.length - 1];
      tradeMarks(id, single ? "" : nm + ": ").forEach((k) => {
        if (!unit) {   // Worth: the marker sits on the worth line that day (or, before tracking, at what you had paid so far)
          const near = ser.pts.reduce((b2, q) => (!b2 || Math.abs(q.t - k.t) < Math.abs(b2.t - k.t) ? q : b2), null);
          k.v = near && Math.abs(near.t - k.t) < 36 * 3600e3 ? near.v : rowsOf("ledger_all").filter((l) => l.id === id && l.how === "bought" && new Date(l.date + "T" + (l.time || "12:00") + ":00").getTime() <= k.t).reduce((s2, l) => s2 + l.qty * l.unit, 0);
        }
        marks.push(k);
      });
    });
    if (refs.length > 3) refs.forEach((r) => { r.tag = null; });
    // many lines in Price vs paid: each item as % above or below what you paid, so they share one scale and one break-even line
    const asPct = unit && series.length > 3;
    if (asPct) {
      const chartSeries = series.filter((s) => s.paid > 0).map((s) => Object.assign({}, s, { pair: false, legendTip: null, tip: s.label + ": vs bought for", pts: s.pts.map((p) => Object.assign({}, p, { raw: p.v, v: p.v / s.paid - 1 })) }));
      const paidOf = new Map(series.map((s) => [s.id, s.paid]));
      const pm = marks.filter((k) => paidOf.get(k.id) > 0).map((k) => Object.assign({}, k, { v: k.v / paidOf.get(k.id) - 1 }));
      U.lineChart(el, chartSeries, [{ label: "What you paid (break-even)", v: 0, color: "#e6c35c", tag: "Break-even" }], { marks: pm, yfmt: (v) => U.pct(v, true), tipfmt: (v) => U.pct(v, true),
        tipextra: (p) => ["  · lowest ", U.coin(Math.round(p.raw), { trim: false })], aria: "Each item's lowest price against what you paid for it" });
    } else U.lineChart(el, series, refs, { marks: marks, yfmt: U.short, tipfmt: (v) => U.coin(v, { trim: false }), tipextra: tipextra, deltas: true, aria: unit ? "Market price per unit over time against what you paid" : "Value of your positions over time" });
    const chg = (a, b) => (b > 0 ? (a - b) / b : null);
    const tb = el$("table", "tbl sumtab"), hd = el$("tr");
    const lastSnap = rowsOf("snaps").length ? U.when(rowsOf("snaps")[rowsOf("snaps").length - 1].t).slice(11) : "";
    [["", ""], [unit ? "Lowest now" : "Worth now", "The latest snapshot" + (lastSnap ? " (" + lastSnap + ")" : "") + ", not the day's average shown in the chart"], ["vs last", "Against the snapshot before"], ["vs start", "Against the first snapshot"]]
      .concat(unit ? [["Bought for (average)", ""], ["Now vs bought", ""]] : [["vs paid", ""]]).forEach(([t, ti]) => { const h = el$("th", "", t); if (ti) h.title = ti; hd.append(h); });
    const th = el$("thead"); th.append(hd); const bd = el$("tbody");
    series.forEach((s) => {
      if (!s.pts.length) return;
      const last = s.pts[s.pts.length - 1], prev = s.pts.length > 1 ? s.pts[s.pts.length - 2] : null, first = s.pts[0];
      const sw = el$("i", "sw"); sw.style.background = s.color;
      const name = el$("span"); name.append(sw);
      if (s.id != null) { const ic = iconImg(s.id); if (ic) name.append(ic, " "); name.dataset.tip = s.id; }
      name.append(document.createTextNode(s.label));
      const cell = (p) => { if (!p) return "—"; const v = chg(last.v, p.v); return v == null ? "—" : pctNode(v); };
      const cells = [name, U.coin(last.v), cell(prev), cell(first)];
      const m = avgOf.get(s.label);
      if (!unit) cells.push(m == null ? "—" : pctNode(chg(last.v, m)));
      else cells.push(m == null ? "—" : U.coin(m), m == null ? "—" : pctNode(chg(last.v, m)));
      bd.append(tr(null, cells));
    });
    tb.append(th, bd);
    const sc = el$("div", "scroll sumwrap"); sc.append(tb);   // long lists scroll inside the card
    el.append(sc);
  });
  dash.draw("log_rows", (tb) => {
    if (!ready(tb, ["ledger_all"])) return;
    const rows = tv("log", rowsOf("ledger_all").slice().reverse(), [(r) => r.date + " " + (r.time || ""), (r) => r.item, (r) => r.how, (r) => r.qty, (r) => r.unit, null], (r) => r.item);
    tb.replaceChildren(...rows.map((r) => {
      const kind = r.how === "sold" || r.how === "vendored" ? "sell" : r.how === "collected" ? "coll" : "buy";
      const t = el$("span", "kind", ({ collected: "Collected", sold: "Sold", vendored: "Vendored", buyback: "Bought back" })[r.how] || "Bought");
      const row = tr(r.key, [r.time ? r.date + " " + r.time : r.date, nameCell(r.item, r.id), t, String(r.qty), r.how === "collected" && !r.unit ? "—" : U.coin(r.unit), el$("span", "muted", r.src === "legacy" || r.src === "hand" ? "typed in" : "")], r.id);
      row.classList.add("lg-" + kind);
      return row;
    }));
  });
  // ---------- messages under the game-file sections ----------
  const drawOf = { gold: "gd_msg", hold: "hd_msg" };
  function say(k, ok, text) { WOW.msg[k] = { ok: ok, text: text }; dash.draw(drawOf[k]); }
  WOW.say = say;
  Object.keys(drawOf).forEach((k) => dash.draw(drawOf[k], (el) => { const m = WOW.msg[k]; el.textContent = m ? m.text : ""; el.dataset.tone = m ? (m.ok ? "up" : "down") : ""; }));
  // ---------- item search (header and Explorer) ----------
  // Best match first: the exact name, names that start with the text, then the rest; within each, items in the chosen category
  // come first (others are still found), then those with the most listings now.
  function findItems(txt) {
    const t = plain(txt);
    if (!t || D("names").status !== "ok") return [];
    const hit = matcher(t), n = new Map(rowsS("latest").map((r) => [r.id, r.n || 0]));
    return D("names").data.filter((r) => hit(r.name)).map((r) => { const p = plain(r.name); return { r: r, k: p === t ? 0 : p.startsWith(t) ? 1 : 2, c: catOk(r.id) ? 0 : 1, n: n.get(r.id) || 0 }; })
      .sort((a, b) => (a.k === 0 ? 0 : 1) - (b.k === 0 ? 0 : 1) || a.c - b.c || a.k - b.k || b.n - a.n || a.r.name.localeCompare(b.r.name)).map((x) => x.r);
  }
  const MAXHITS = 30;
  // suggestions under a search box: arrow keys or the mouse to choose, Enter opens the highlighted one (the best match at first)
  function itemSearch(inp, open) {
    const box = el$("div", "sugg"); box.id = inp.id + "-list"; box.hidden = true; box.setAttribute("role", "listbox");
    inp.setAttribute("role", "combobox"); inp.setAttribute("aria-autocomplete", "list"); inp.setAttribute("aria-controls", box.id); inp.setAttribute("aria-expanded", "false");
    inp.parentNode.append(box);
    let hits = [], at = 0;
    const show = (on) => { box.hidden = !on; inp.setAttribute("aria-expanded", String(on)); if (!on) inp.removeAttribute("aria-activedescendant"); };
    const mark = () => { [...box.children].forEach((o, i) => { if (!hits.length) return; o.setAttribute("aria-selected", String(i === at)); if (i === at) { inp.setAttribute("aria-activedescendant", o.id); if (o.scrollIntoView) o.scrollIntoView({ block: "nearest" }); } }); };
    const choose = (r) => { show(false); inp.blur(); open(r); };
    const look = () => {
      hits = findItems(inp.value).slice(0, MAXHITS); at = 0;
      if (!plain(inp.value)) return show(false);
      box.replaceChildren(...(hits.length ? hits.map((r, i) => {
        const o = el$("div", "sg"), ic = iconImg(r.id), q = qualityOf(r.id); o.id = box.id + i; o.setAttribute("role", "option"); o.dataset.i = i;
        if (ic) o.append(ic);
        o.append(el$("span", q == null ? "" : "nm q" + q, r.name)); o.dataset.tip = r.id; o.dataset.tipside = "1";
        return o;
      }) : [el$("div", "sgnone", D("names").status === "loading" ? "Loading…" : "No item found")]));
      show(true); mark();
    };
    inp.addEventListener("input", look);
    inp.addEventListener("focus", () => { if (inp.value) look(); });
    inp.addEventListener("blur", () => show(false));
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); if (box.hidden) look(); if (hits[at]) choose(hits[at]); }
      else if (e.key === "Escape") show(false);
      else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && hits.length) { e.preventDefault(); if (box.hidden) return look(); at = (at + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length; mark(); }
    });
    box.addEventListener("mousedown", (e) => e.preventDefault());   // keeps the box open until the click lands
    box.addEventListener("click", (e) => { e.preventDefault(); const o = e.target.closest(".sg"); if (o) choose(hits[+o.dataset.i]); });
  }
  const val = (sel) => { const e = document.querySelector(sel); return e ? e.value : ""; };
  const coins = (g, s, c) => (+val(g) || 0) * 10000 + (+val(s) || 0) * 100 + (+val(c) || 0);

  const CLASS = { 1: "Warrior", 2: "Paladin", 3: "Hunter", 4: "Rogue", 5: "Priest", 6: "Death Knight", 7: "Shaman", 8: "Mage", 9: "Warlock", 10: "Monk", 11: "Druid", 12: "Demon Hunter", 13: "Evoker" };
  dash.draw("hold_note", (el) => {
    const bad = ["holdings_saved", "hold_totals", "ledger_pl", "holdings_view"].filter((k) => D(k).status !== "ok");
    if (bad.length) { el.textContent = D("holdings_saved").status === "loading" ? "" : "Waiting for: " + bad.map((k) => k + " (" + D(k).status + (D(k).error ? ": " + (D(k).error.message || D(k).error) : "") + ")").join(", "); return; }
    const all = rowsOf("holdings_view"), listed = all.filter((r) => r.price != null);
    const at = rowsOf("holdings_saved").reduce((m, c) => Math.max(m, c.at || 0), 0);
    const auto = rowsOf("ledger_pl").filter((r) => r.auto > 0);
    el.textContent = all.length ? "" : "Nothing read from the game yet. Connect your game file at the top of the page.";
  });
  dash.draw("hold_chars", (tb) => {
    if (!ready(tb, ["holdings_chars"])) return;
    const rows = tv("chars", rowsOf("holdings_chars"), [(r) => r.char, (r) => CLASS[r.cls] || "", (r) => r.money, (r) => r.units, (r) => r.worth, (r) => r.money + r.worth], (r) => r.char);
    tb.replaceChildren(...rows.map((r) => tr(r.char, [whoNode(r.char, r.cls), CLASS[r.cls] || "—", U.coin(r.money, { trim: true }), U.num(r.units), U.coin(r.worth, { trim: true }), U.coin(r.money + r.worth, { trim: true })])));
    if (rows.length) tb.append(totRow(["Total", "", U.coin(sumOf(rows, (r) => r.money), { trim: true }), U.num(sumOf(rows, (r) => r.units)), U.coin(sumOf(rows, (r) => r.worth), { trim: true }), U.coin(sumOf(rows, (r) => r.money + r.worth), { trim: true })]));
  });


  // ---------- explorer ----------
  function selId() {
    if (WOW.id) return WOW.id;
    if (D("ledger_all").status !== "ok" || D("latest").status !== "ok") return null;
    const l = rowsOf("ledger_all");
    if (l.length) WOW.id = l[0].id;
    else { const h = rowsOf("latest"); if (h.length) WOW.id = h.reduce((m, r) => (r.n > m.n ? r : m)).id; }
    return WOW.id;
  }
  const waitSel = () => selId() == null;

  // ---------- picking an item (any row, any table) ----------
  // picking an item redraws only the Explorer; the highlighted row and chip in other tables are switched without rebuilding them
  const redrawItem = () => ["istats", "chart", "chart_gap", "chart_supply", "chart_sold", "ch_hour", "hour_note", "ch_dayext", "dayext_note", "ch_week", "week_note", "calc_panel"].forEach((n) => dash.draw(n));
  function markSelected(id) {
    document.querySelectorAll("tr.sel").forEach((r) => r.classList.remove("sel"));
    document.querySelectorAll('tr[data-item="' + id + '"]').forEach((r) => r.classList.add("sel"));
    document.querySelectorAll("[data-draw=pos_chips] button[data-id]").forEach((b) => { if (+b.dataset.id === id) b.setAttribute("aria-pressed", "true"); else b.removeAttribute("aria-pressed"); });
  }
  // the dropdown shows the item under yours, else under the fund's ("f" + id)
  const pickHeld = (sel, id) => { const has = new Set([...sel.options].map((o) => o.value)); sel.value = [String(id), "f" + id].find((v) => has.has(v)) || ""; };
  function select(id, jump) {
    WOW.id = id; redrawItem(); markSelected(id);
    const hp = document.getElementById("holdpick"); if (hp) pickHeld(hp, id);
    if (jump) { openTab("explorer"); const t = document.querySelector("#h-explorer"); if (t && t.scrollIntoView) t.scrollIntoView({ block: "start" }); }
  }
  const root = document.querySelector(".wow");
  if (root) {
    root.addEventListener("click", (e) => {
      if (e.target.closest("a, button, input, select, textarea")) return;
      const row = e.target.closest("tr[data-item]"); if (!row) return;
      select(+row.dataset.item, true);
    });
    root.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const row = e.target.closest && e.target.closest("tr[data-item]"); if (row && e.target === row) select(+row.dataset.item, true);
    });
  }
  const pick = document.querySelector("#pick");
  if (pick) itemSearch(pick, (r) => { pick.value = r.name; select(r.id, false); });
  // Explorer: one dropdown with what you hold now (most valuable first) instead of a chip per item
  dash.draw("hold_pick", (sel) => {
    if (!ready(sel, ["ledger_pl"])) return;
    const rows = rowsS("ledger_pl").filter((r) => r.qty > 0).sort((a, b) => (b.value || 0) - (a.value || 0) || a.item.localeCompare(b.item));
    const fund = rowsOf("fund_pos").filter((r) => r.qty > 0), nmOf = new Map(rowsOf("names").map((r) => [r.id, r.name]));
    const first = el$("option", "", rows.length || fund.length ? "Pick an item" : "Nothing held yet"); first.value = "";
    const group = (label, list, pre) => { const g = el$("optgroup"); g.label = label + " (" + list.length + ")"; g.append(...list.map((r) => {
      const v = pre ? r.worth : r.value, o = el$("option", "", (r.item || nmOf.get(r.id) || "Item " + r.id) + "  ×" + U.num(r.qty) + (v ? "  ·  " + U.coinText(v) : ""));
      o.value = pre + r.id; o.title = itemTitle(r.id); return o;
    })); return g; };
    sel.replaceChildren(first, ...(rows.length ? [group("Yours", rows, "")] : []), ...(fund.length ? [group(fundName(), fund, "f")] : []));
    pickHeld(sel, WOW.id);
    sel.onchange = () => { const v = sel.value; if (!v) return; select(+v.replace("f", ""), false); sel.value = v; };
  });
  // header: sell calculator. Pick a held item, type a quantity: what it brings at today's lowest after the 5% cut, and against what it cost
  WOW.sc = WOW.sc || { id: "", qty: "" };
  dash.draw("sellcalc", (box) => {
    if (D("ledger_pl").status !== "ok") {   // no game file read yet: keep the calculator visible, disabled
      const s0 = el$("select"); s0.disabled = true; s0.append(el$("option", "", "Waiting for your game file"));
      const c0 = el$("div", "scctl"); c0.append(s0); box.replaceChildren(el$("span", "lbl", "Sell calculator"), c0); return;
    }
    const rows = rowsOf("ledger_pl").filter((r) => r.qty > 0 && r.price != null).sort((a, b) => (b.value || 0) - (a.value || 0) || a.item.localeCompare(b.item));
    const lbl = el$("span", "lbl", "Sell calculator");
    lbl.title = "At today's lowest buyout per unit. The listing deposit is not included.";
    const sel = el$("select"); sel.setAttribute("aria-label", "Item to sell");
    const first = el$("option", "", rows.length ? "Pick an item" : "Nothing held yet"); first.value = "";
    sel.append(first, ...rows.map((r) => { const o = el$("option", "", r.item + "  ×" + U.num(r.qty)); o.value = r.id; o.title = itemTitle(r.id); return o; }));
    const qty = el$("input"); qty.type = "number"; qty.min = "1"; qty.step = "1"; qty.placeholder = "Qty"; qty.setAttribute("aria-label", "Quantity");
    const out = el$("div", "scout");
    if (rows.some((r) => String(r.id) === String(WOW.sc.id))) { sel.value = String(WOW.sc.id); qty.value = WOW.sc.qty; } else WOW.sc = { id: "", qty: "" };
    const calc = () => {
      const r = rows.find((x) => String(x.id) === sel.value);
      if (!r) { out.replaceChildren(); return; }
      let q = Math.floor(+qty.value || 0);
      if (q < 1) { q = r.qty; qty.value = q; }
      WOW.sc = { id: sel.value, qty: qty.value };
      const gross = r.price * q, net = Math.round(r.price * 0.95) * q;
      const cost = r.qty ? Math.round(r.cost / r.qty * q) : 0, pl = net - cost;
      const main = el$("b", "scnet"); main.append(U.coin(net, { trim: false }));
      main.title = U.num(q) + " × " + U.coinText(r.price) + " = " + U.coinText(gross) + " before the cut" + (q > r.qty ? " (you hold " + U.num(r.qty) + ")" : "");
      const each = el$("span", "sm"), sn = rowsOf("snaps");
      each.append(" · lowest ", U.coin(r.price, { trim: false }), " each");
      each.title = "Lowest buyout per unit in the latest prices" + (sn.length ? " (" + U.when(sn[sn.length - 1].t) + ")" : "");
      const parts = [main, el$("span", "sm muted", " after 5% cut"), each];
      const vs = el$("span", "sm"); vs.append(" · ", U.coin(pl, { signed: true, tone: true, trim: true }), " vs paid");
      vs.title = cost ? "What these " + U.num(q) + " cost you: " + U.coinText(cost) + " (collected and crafted units count as free)" : "Collected or crafted: they cost you nothing";
      parts.push(vs);
      if (r.vendor) { const v = el$("span", "sm muted"); v.append(" · vendor ", U.coin(r.vendor * q, { trim: true })); v.title = "What a vendor pays for " + U.num(q); parts.push(v); }
      out.replaceChildren(...parts);
    };
    sel.onchange = () => { qty.value = ""; calc(); };
    qty.oninput = () => { if (qty.value !== "") calc(); };
    qty.onchange = calc;
    const ctl = el$("div", "scctl"); ctl.append(sel, qty);
    box.replaceChildren(lbl, ctl, out);
    calc();
  });
  // header: profession / item cooldowns per character, counting down (from the addon, v0.5.6)
  const cdLeft = (ms) => { const m = Math.ceil(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60; return (d ? d + "d " : "") + (d || h ? h + "h " : "") + mm + "m"; };
  dash.draw("cooldowns", (box) => {
    const rows = D("cooldowns_saved").status === "ok" ? rowsOf("cooldowns_saved").slice() : [];
    if (!rows.length) { box.replaceChildren(); return; }
    rows.sort((a, b) => (a.ready || 0) - (b.ready || 0) || a.name.localeCompare(b.name));
    const lbl = el$("span", "lbl", "Cooldowns");
    const list = el$("div", "cdlist");
    const paint = () => {
      const now = Date.now();
      list.replaceChildren(...rows.map((r) => {
        const row = el$("div", "cdrow"), left = r.ready - now, ok = !(left > 0);
        row.append(el$("span", "cdname", r.name), el$("span", "sm muted", " · "), whoNode(r.char, r.cls), el$("span", "sm muted", " · "), (() => { const b = el$("b", "cdleft", ok ? "Ready" : cdLeft(left)); if (ok) b.dataset.tone = "up"; return b; })());
        row.title = (ok ? "Ready" : "Ready at " + U.when(r.ready)) + (r.dur ? " · cooldown " + cdLeft(r.dur * 1000) : "") + " · read in game " + (r.at ? U.when(r.at) : "–");
        return row;
      }));
    };
    paint();
    clearInterval(WOW.cdTimer); WOW.cdTimer = setInterval(() => { if (box.isConnected) paint(); else clearInterval(WOW.cdTimer); }, 30000);
    box.replaceChildren(lbl, list);
  });
  dash.draw("pos_chips", (el) => {
    if (!ready(el, ["ledger_pl"])) return;
    const rows = rowsS("ledger_pl");
    if (!rows.length) { el.replaceChildren(el$("span", "muted", "No positions yet.")); return; }
    const chip = (r) => { const b = el$("button", "chip"); b.type = "button"; const ic = iconImg(r.id); if (ic) b.append(ic, " "); b.append(document.createTextNode(r.item)); b.dataset.id = r.id; b.dataset.tip = r.id; if (r.id === WOW.id) b.setAttribute("aria-pressed", "true"); return b; };
    if (!WOW.group || !catMap().size) { el.replaceChildren(...rows.map(chip)); el.onclick = (e) => { const b = e.target.closest("button[data-id]"); if (b) select(+b.dataset.id, false); }; return; }
    const by = new Map();   // class -> type -> positions
    for (const r of rows) { const c = catMap().get(r.id), cls = c ? c.cls : NOCAT, sub = c ? c.sub || "Other" : ""; if (!by.has(cls)) by.set(cls, new Map()); const m = by.get(cls); if (!m.has(sub)) m.set(sub, []); m.get(sub).push(r); }
    const box = el$("div", "chipgroups");
    for (const [cls, subs] of [...by].sort((a, b) => (a[0] === NOCAT) - (b[0] === NOCAT) || a[0].localeCompare(b[0]))) {
      const all = [...subs.values()].flat(), key = "chips|" + cls;
      const d = el$("div", "chipgrp"), sm = el$("div", "chiphead"), body = el$("div", "chipbody");
      sm.append(el$("span", "garrow", ""), el$("b", "", cls), el$("span", "sm", "  " + all.length + (all.length === 1 ? " item" : " items")));
      sm.tabIndex = 0; sm.setAttribute("role", "button");
      const isOpen = () => (WOW.grpState.has(key) ? WOW.grpState.get(key) : WOW.grpAll ? WOW.grpAll === "open" : all.some((r) => r.id === WOW.id));   // closed at first, except the group of the item you are looking at
      const paint = () => { const o = isOpen(); body.hidden = !o; sm.setAttribute("aria-expanded", String(o)); sm.firstChild.textContent = o ? "▾ " : "▸ "; };
      const flip = () => { WOW.grpState.set(key, !isOpen()); paint(); };   // the state is stored at once, so a redraw keeps it
      sm.addEventListener("click", flip);
      sm.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } });
      d.append(sm, body);
      for (const [sub, list] of [...subs].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (sub) body.append(el$("div", "chipsub", sub));
        const w = el$("div", "chips"); w.append(...list.map(chip)); body.append(w);
      }
      paint();
      box.append(d);
    }
    el.replaceChildren(box);
    el.onclick = (e) => { const b = e.target.closest("button[data-id]"); if (b) select(+b.dataset.id, false); };
  });
  const q = document.querySelector("#q");
  if (q) q.addEventListener("input", () => { WOW.q = q.value; dash.draw("scanner_rows"); dash.draw("scanner_note"); });
  WOW.preset = "listed";
  document.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => {
    WOW.preset = b.dataset.preset;
    document.querySelectorAll("[data-preset]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    dash.draw("scanner_rows"); dash.draw("scanner_note");
  }));
  function usesCell(r) {
    const list = r.uses ? r.uses.split(", ") : [];
    const text = (r.writ ? "Writ · " : "") + (list.length ? list.slice(0, 2).join(", ") + (list.length > 2 ? " +" + (list.length - 2) : "") : "—");
    const s = el$("span", "uses", text);
    s.title = (r.writ ? "Craftsman's Writ item. " : "") + (r.uses ? "Used in: " + r.uses : "");
    return s;
  }
  const NEAR = 0.1;
  const underUnits = (r) => (r.under_units == null ? "—" : (r.under_capped ? "at least " : "") + U.num(r.under_units));
  const underProfit = (r) => (r.under_profit == null ? "—" : r.under_profit > 0 ? U.coin(r.under_profit, { signed: true, tone: true }) : "none");
  const SCOLS = [(r) => r.name, (r) => r.min, (r) => r.vendor, (r) => r.vs_vendor, (r) => r.under_units, (r) => r.under_profit, (r) => r.n, (r) => r.chg24, (r) => r.dev7, (r) => r.sold_day, (r) => r.uses];
  WOW.tag = "";
  function scanRows() {
    const term = plain(WOW.q);
    let rows = rowsOf("scanner");
    if (term) { const hit = matcher(term); rows = rows.filter((r) => hit(r.name)); }
    if (WOW.tag === "writ") rows = rows.filter((r) => r.writ);
    else if (WOW.tag) rows = rows.filter((r) => r.uses.split(", ").includes(WOW.tag) || r.makes.split(", ").includes(WOW.tag));
    const p = WOW.preset, cmp = (f, dir) => (a, b) => dir * (f(a) - f(b));
    if (p === "floor") rows = rows.filter((r) => r.vendor != null && r.vs_vendor <= NEAR).sort(cmp((r) => r.vs_vendor, 1));
    else if (p === "falling") rows = rows.filter((r) => r.chg24 != null && r.chg24 < 0 && r.n >= 5).sort(cmp((r) => r.chg24, 1));
    else if (p === "rising") rows = rows.filter((r) => r.chg24 != null && r.chg24 > 0 && r.n >= 5).sort(cmp((r) => r.chg24, -1));
    else if (p === "below") rows = rows.filter((r) => r.vendor != null && r.vs_vendor < 0).sort(cmp((r) => r.under_profit || 0, -1));
    else if (p === "selling") rows = rows.filter((r) => r.sold_day != null && r.sold_day > 0).sort(cmp((r) => r.sold_day, -1));
    else rows = rows.slice().sort(cmp((r) => r.n, -1));
    return tv("scan", rows, SCOLS, (r) => r.name);
  }
  const tagSel = document.querySelector("#tag");
  if (tagSel) tagSel.addEventListener("change", () => { WOW.tag = tagSel.value; dash.draw("scanner_rows"); dash.draw("scanner_note"); });
  dash.draw("tagsel", (el) => {
    const profs = new Set();
    if (D("scanner").status === "ok") for (const r of D("scanner").data) for (const f of [r.uses, r.makes]) if (f) f.split(", ").forEach((x) => profs.add(x));
    const opts = [["", "All items"], ["writ", "Craftsman's Writ items"]].concat([...profs].sort().map((p) => [p, "Used or made by " + p]));
    el.replaceChildren(...opts.map(([v, t]) => { const o = el$("option", "", t); o.value = v; if (v === WOW.tag) o.selected = true; return o; }));
  });
  dash.draw("scanner_rows", (tb) => {
    if (!ready(tb, ["scanner"])) return;
    selId();
    tb.replaceChildren(...scanRows().map((r) => {
      const t = tr(r.id, [nameCell(r.name, r.id), U.coin(r.min), r.vendor == null ? "—" : U.coin(r.vendor), r.vs_vendor == null ? "—" : pctNode(r.vs_vendor), underUnits(r), underProfit(r), U.num(r.n),
        r.chg24 == null ? "—" : pctNode(r.chg24), devCell(r.id, r.dev7), soldCell(r.sold_day, r.id),
        usesCell(r)], r.id);
      t.tabIndex = 0; return t;
    }));
  });
  dash.draw("scanner_note", (el) => {
    if (D("scanner").status !== "ok") { el.textContent = ""; return; }
    const p = WOW.preset, hasV = rowsOf("scanner").some((r) => r.vendor != null);
    const hasT = rowsOf("scanner").some((r) => r.chg24 != null), hasS = rowsOf("scanner").some((r) => r.sold_day != null);
    const n = scanRows().length;
    let t = "Press a row to see its graphs; the arrow opens it on Wowhead.";
    if ((p === "floor" || p === "below") && !hasV) t = "No vendor values in the data.";
    else if ((p === "falling" || p === "rising") && !hasT) t = "Needs a snapshot from about 24 hours back.";
    else if (p === "selling" && !hasS) t = "No sales estimates yet.";
    else if (!n) t = "No items match.";
    el.textContent = t;
  });
  dash.draw("floor_rows", (tb) => {
    if (!ready(tb, ["scanner"])) return;
    const rows = tv("floor", rowsOf("scanner").filter((r) => r.vendor != null && r.min <= r.vendor).sort((a, b) => b.floor_profit - a.floor_profit), [(r) => r.name, (r) => r.min, (r) => r.vendor, (r) => r.floor_profit, (r) => r.under_units, (r) => r.under_profit, (r) => r.n, (r) => r.qty], (r) => r.name);
    tb.replaceChildren(...rows.map((r) => reg(r, tr(r.id, [nameCell(r.name, r.id), U.coin(r.min), U.coin(r.vendor), U.coin(r.floor_profit, { signed: true, tone: true }), underUnits(r), underProfit(r), U.num(r.n), U.num(r.qty)], r.id))));
    if (rows.length) tb.append(totRow(GSUM.floor(rows)));
  });
  GSUM.floor = (rows) => ["Total", "", "", "", U.num(sumOf(rows, (r) => r.under_units)), goldS(sumOf(rows, (r) => r.under_profit)), U.num(sumOf(rows, (r) => r.n)), U.num(sumOf(rows, (r) => r.qty))];
  GSUM.flip = (rows) => ["Total", "", "", "", "", "", U.num(sumOf(rows, (r) => r.units)), goldS(sumOf(rows, (r) => r.total)), "", "", ""];
  dash.draw("floor_note", (el) => {
    if (D("scanner").status !== "ok") { el.textContent = ""; return; }
    const hasV = rowsOf("scanner").some((r) => r.vendor != null);
    el.textContent = !hasV ? "No vendor values in the data."
      : "Items listed at or below what a vendor pays. Buying and selling to a vendor cannot lose money, but the lowest listing may be a single unit, so check the stack size before you rely on it.";
  });

  dash.draw("istats", (el) => {
    if (!ready(el, ["latest", "trends", "scanner"])) return;
    const id = selId();
    if (id == null) return;
    const L = rowsOf("latest").find((r) => r.id === id), T = rowsOf("trends").find((r) => r.id === id), SC = rowsOf("scanner").find((r) => r.id === id);
    // what you hold and what the joint fund holds, in two boxes next to each other: units per character, then cost and profit.
    // Yours is always shown, also at 0; the fund's only when it holds or has traded the item
    const ownBox = (name, cls, list, P) => {
      const d = el$("div", "own" + cls), h = el$("div", "ownhead"), n = unitsOf(list), g = el$("div", "mini");
      const wait = D("holdings_tradeable").status !== "ok" || !rowsOf("gamedb").length;
      const b = el$("b", "", wait ? "—" : U.num(n)); b.title = wait ? "Waiting for your game file" : n ? "" : "None in bags, bank, mail, on the AH or in the warband bank (soulbound and guild bank not counted)";
      h.append(el$("span", "", name), b); d.append(h);
      if (n) d.append(ownerList(list));
      const add = (label, node) => { const c = el$("div"), v = el$("b"); v.append(node instanceof Node ? node : document.createTextNode(node)); c.append(el$("span", "lbl", label), v); g.append(c); };
      if (P && P.held) { add("Avg buy price", P.avg == null ? "—" : U.coin(P.avg)); add("Break-even", beCell(breakEven(P.avg), L ? L.min : null)); add("Paid total", U.coin(P.cost || 0)); add("After 5% cut (total)", P.after == null ? "—" : U.coin(P.after)); }
      if (P) add("Realized", U.coin(P.real || 0, { signed: true, tone: true }));
      if (P && P.held) add("Unrealized", U.coin(P.unreal || 0, { signed: true, tone: true }));
      if (g.children.length) d.append(g);
      return d;
    };
    const HP = rowsOf("ledger_pl").find((r) => r.id === id), FP = rowsOf("fund_pos").find((r) => r.id === id), FO = fundOwnersOf(id);
    const owns = el$("div", "owns");
    owns.append(ownBox("Yours", "", ownersOf(id), HP && (HP.qty > 0 || HP.sold > 0) ? { held: HP.qty > 0, avg: HP.avg, cost: HP.cost, after: HP.after, real: HP.real, unreal: HP.unreal } : null));
    if (FP || FO.length) owns.append(ownBox(fundName(), " fund", FO, FP ? { held: FP.qty > 0, avg: FP.avg, cost: FP.heldCost, after: FP.low == null ? null : FP.worth, real: FP.realized, unreal: FP.unrealized } : null));
    if (!L) {
      const h0 = el$("h3"); const nm0 = (rowsOf("names").find((r) => r.id === id) || {}).name; h0.append(nameCell(nm0 || "Item " + id, id));
      el.replaceChildren(h0, owns, el$("span", "muted", "No current listings, or not tracked here.")); return;
    }
    const cell = (label, node, src, field) => {
      const d = el$("div"), v = el$("b"); v.append(node);
      v.dataset.source = src; v.dataset.field = field; v.dataset.where = "id=" + id;
      d.append(el$("span", "lbl", label), v); return d;
    };
    const grid = el$("div", "mini");
    grid.append(cell("Lowest now", U.coin(L.min), "latest", "min"), cell("Median now", U.coin(L.med), "latest", "med"),
      cell("Listings", U.num(L.n), "latest", "n"), cell("Units for sale", U.num(L.qty), "latest", "qty"),
      cell("Vendor value", SC && SC.vendor != null ? U.coin(SC.vendor) : document.createTextNode("—"), "scanner", "vendor"));
    if (SC && SC.vs_vendor != null) grid.append(cell("Lowest now vs vendor", pctNode(SC.vs_vendor), "scanner", "vs_vendor"));
    if (T) {
      const pc = (v) => (v == null ? "—" : pctNode(v));
      grid.append(cell("Change since previous snapshot", pc(T.chg_prev), "trends", "chg_prev"), cell("Change over 24 h", pc(T.chg24), "trends", "chg24"),
        cell("vs normal", devCell(T.id, T.dev7, true), "trends", "dev7"), cell("Supply change over 24 h", pc(T.supply24), "trends", "supply24"),
        cell("Estimated sold per day", T.sold_day == null ? "—" : U.num(T.sold_day, 1), "trends", "sold_day"),
        cell("Days of supply", T.days_supply == null ? "—" : U.num(T.days_supply, 1), "trends", "days_supply"));
    }
    const h3 = el$("h3"); h3.append(nameCell(L.name, L.id));
    el.replaceChildren(h3, owns, grid);
  });

  function itemSeries(id) {
    if (D("hist").status !== "ok" || D("snaps").status !== "ok") return null;
    const r = D("hist").data.find((x) => x.id === id);
    return r ? { r: r, T: D("snaps").data.map((s) => s.t) } : { r: null, T: [] };
  }
  const pts = (S, key) => S.T.map((t, k) => ({ t: t, v: S.r[key][k] })).filter((p) => p.v != null);
  dash.draw("chart", (el) => {
    if (!ready(el, ["hist", "snaps", "ledger_pl", "trends"])) return;
    if (waitSel()) return;
    const S = itemSeries(WOW.id);
    if (!S || !S.r) return U.empty(el, "No price history for this item yet.");
    const lp = rowsOf("ledger_pl").find((r) => r.id === WOW.id), NT = trendOf(WOW.id), refs = [];
    if (NT && NT.avg7) refs.push({ label: "Normal price", tip: "Normal price: median of the hourly lowest prices over 7 days", v: NT.avg7, color: "#9fb8d8", tag: "Normal " + U.coinText(NT.avg7) });
    if (lp && lp.avg != null) refs.push({ label: "Your avg buy price", v: lp.avg, color: "#e6c35c", tag: "You paid " + U.coinText(lp.avg) });
    U.lineChart(el, [{ label: "Lowest price", color: U.pal[0], pts: pts(S, "m") }, { label: "Median price", color: U.pal[1], pts: pts(S, "d") }],
      refs, { marks: tradeMarks(WOW.id, "").concat(fundMarks(WOW.id)), yfmt: U.short, tipfmt: (v) => U.coin(v, { trim: false }), aria: "Price history: lowest buyout and median" });
  });
  dash.draw("chart_supply", (el) => {
    if (!ready(el, ["hist", "snaps"])) return;
    if (waitSel()) return;
    const S = itemSeries(WOW.id);
    if (!S || !S.r) return U.empty(el, "No supply history for this item yet.");
    U.lineChart(el, [{ label: "Units for sale", color: U.pal[0], pts: pts(S, "q") }], [], { yfmt: (v) => U.num(v), tipfmt: (v) => U.num(v), height: 200, zero: true, aria: "Units for sale over time" });
  });
  dash.draw("chart_sold", (el) => {
    if (!ready(el, ["hist", "snaps"])) return;
    if (waitSel()) return;
    const S = itemSeries(WOW.id);
    if (!S || !S.r) return U.empty(el, "No sales estimates for this item yet.");
    const p = pts(S, "o");
    if (!p.length) return U.empty(el, "No sales estimates for this item yet.");
    U.lineChart(el, [{ label: "Estimated units sold", color: U.pal[0], pts: p }, { label: "Estimated units expired", color: U.pal[1], pts: pts(S, "x") }], [],
      { yfmt: (v) => U.num(v), tipfmt: (v) => U.num(v), height: 200, zero: true, aria: "Estimated units sold and expired per snapshot interval" });
  });

  // ---------- hover bubble: professions and quest links ----------
  WOW.tip = null;
  if (root) {
    root.addEventListener("mouseover", (e) => {
      const n = e.target.closest && e.target.closest("[data-tip]");
      const sc = e.target.closest && e.target.closest("[data-sales]");
      const rw = !n && !sc && e.target.closest && e.target.closest("tr[data-recipe]");
      const key = sc ? "s" + sc.dataset.sales : n ? "i" + n.dataset.tip : rw ? "r" + rw.dataset.recipe : null;
      if (key === (WOW.tip && WOW.tip.key)) return;
      if (key) { const r = (sc || n || rw).getBoundingClientRect(); WOW.tip = { key: key, sales: sc ? +sc.dataset.sales : null, id: n ? +n.dataset.tip : null, recipe: rw ? +rw.dataset.recipe : null, x: r.left, top: r.top, bottom: r.bottom, right: r.right, side: !!(n && !sc && n.dataset.tipside) }; } else WOW.tip = null;
      dash.draw("itip");
    });
  }
  if (root) root.addEventListener("mouseleave", () => { if (WOW.tip) { WOW.tip = null; dash.draw("itip"); } });
  function placeTip(el, t) {
    el.style.display = "block";
    const w = el.offsetWidth, h = el.offsetHeight, rr = root.getBoundingClientRect();
    el.style.left = Math.max(8, Math.min(t.x - rr.left, rr.width - w - 8)) + "px";
    if (t.side && t.right + w + 16 < rr.right) { el.style.left = t.right - rr.left + 10 + "px"; el.style.top = Math.max(8, Math.min(t.top, window.innerHeight - h - 8)) - rr.top + "px"; return; }   // next to a search suggestion, so the list stays readable
    el.style.top = (t.bottom + h + 12 > window.innerHeight ? t.top - rr.top - h - 6 : t.bottom - rr.top + 6) + "px";
  }
  dash.draw("itip", (el) => {
    const t = WOW.tip;
    if (!t) { el.style.display = "none"; el.replaceChildren(); return; }
    // the head: icon, name in its rarity colour, category under it
    const head = (id, name, sub) => {
      const d = el$("div", "ttitle"), ic = id == null ? null : iconImg(id), x = el$("div"), q = id == null ? null : qualityOf(id);
      if (ic) d.append(ic);
      x.append(el$("b", q == null ? "" : "nm q" + q, name)); if (sub) x.append(el$("div", "tsub", sub));
      d.append(x); return d;
    };
    const sec = (...kids) => { const d = el$("div", "tsec"); d.append(...kids); return d; };
    const row = (label, node) => { const d = el$("div", "trow"); d.append(el$("span", "tlbl", label), node instanceof Node ? node : el$("span", "", node)); return d; };
    if (t.sales != null) {
      const nm0 = (D("names").status === "ok" && (D("names").data.find((r) => r.id === t.sales) || {}).name) || "Item " + t.sales;
      const kids0 = [head(t.sales, nm0, "Prices sold at")];
      const SM = rowsOf("salesum").find((r) => r.id === t.sales);
      if (!SM || !SM.su) kids0.push(el$("div", "tlbl", "No sales recorded for this item yet."));
      else {
        kids0.push(sec(row("Average sold", U.coin(Math.round(SM.sv / SM.su))), row("Lowest", U.coin(SM.lo)), row("Highest", U.coin(SM.hi)), row("Units seen sold", U.num(SM.su))));
        const tbl0 = el$("table", "rtab");
        for (const [t0, u, av] of SM.last) {
          const tr_ = el$("tr"), c1 = el$("td", "", U.when(Date.parse(t0)) + ": " + u + " ×"), c2 = el$("td", "num");
          c2.append(U.coin(av));
          tr_.append(c1, c2); tbl0.append(tr_);
        }
        kids0.push(sec(tbl0));
        kids0.push(el$("div", "tlbl", "From auctions that disappeared while not about to expire. Cancellations look the same."));
      }
      el.replaceChildren(...kids0);
      return placeTip(el, t);
    }
    if (t.recipe != null) {
      if (D("recipe_margins").status !== "ok") { el.style.display = "none"; return; }
      const R = rowsOf("recipe_margins").find((x) => x.id === t.recipe);
      if (!R) { el.style.display = "none"; return; }
      const kids = [head(R.out, R.name, R.lvl == null ? R.p + " · learned from a trainer, or level unknown" : R.p + " " + R.lvl), ...ownerBlocks(R.out)];
      const tbl = el$("table", "rtab");
      for (const g of R.reag) {
        const tr_ = el$("tr");
        const c1 = el$("td", "", g.q + " × " + g.name), c2 = el$("td", "num");
        c2.append(g.price == null ? document.createTextNode("no listings") : U.coin(g.price * g.q));
        tr_.append(c1, c2); tbl.append(tr_);
      }
      kids.push(sec(tbl));
      kids.push(sec(row("Reagent cost", R.cost == null ? "incomplete" : U.coin(R.cost)), row("Sells for", R.price == null ? "no listings" : U.coin(R.price * R.qty)),
        ...(R.profit != null ? [row("Profit after 5% cut", U.coin(R.profit, { signed: true, tone: true }))] : [])));
      el.replaceChildren(...kids);
      return placeTip(el, t);
    }
    if (D("scanner").status !== "ok") { el.style.display = "none"; el.replaceChildren(); return; }
    const S = rowsOf("scanner").find((r) => r.id === t.id), I = D("iteminfo").status === "ok" ? D("iteminfo").data.find((r) => r.id === t.id) : null;
    const BI = WOW.bisInfo ? WOW.bisInfo(t.id) : null;
    const nm = (S && S.name) || (D("names").status === "ok" && (D("names").data.find((r) => r.id === t.id) || {}).name) || (BI && BI.name) || "Item " + t.id;
    const profsLoaded = D("profs").status === "ok" && D("profs").data.length > 0;
    const cat = catMap().has(t.id) || !(BI && BI.icls) ? (catMap().size ? catText(t.id) : "") : BI.icls + (BI.isub ? " – " + BI.isub : "");
    const kids = [head(t.id, nm, cat), ...ownerBlocks(t.id)];
    const money = [];
    if (S) money.push(row("Lowest now", U.coin(S.min)));
    if (S && S.vendor != null) money.push(row("Vendor pays", U.coin(S.vendor)));
    if (I && I.writ_id != null) money.push(row("Craftsman's Writ", I.writ_min == null ? "not listed" : U.coin(I.writ_min)));
    if (money.length) kids.push(sec(...money));
    const pills = (label, list) => { const d = el$("div", "tprof"), w = el$("span", "tpills"); w.append(...list.split(", ").map((x) => el$("span", "", x))); d.append(el$("span", "tlbl", label), w); return d; };
    const prof = [];
    if (I && I.uses) prof.push(pills("Used in", I.uses));
    if (I && I.makes) prof.push(pills("Made by", I.makes));
    if (prof.length) kids.push(sec(...prof)); else if (!profsLoaded) kids.push(sec(el$("div", "tlbl", "Profession data not loaded yet")));
    el.replaceChildren(...kids);
    placeTip(el, t);
  });


  // ---------- flip scanner and writ tracker ----------
  WOW.minq = 1; WOW.minlist = 5; WOW.minsold = 1;
  // the Flip scanner filters: rarity, fewest listings and fewest sold per day (rarity and listings also apply to the Opportunity map)
  const flipOk = (r) => (r.q == null || r.q >= WOW.minq) && (r.n == null || r.n >= WOW.minlist) && (!WOW.minsold || (r.sold_day != null && r.sold_day >= WOW.minsold));
  const flipRedraw = () => ["flip_rows", "flip_note", "ch_opp", "opp_note"].forEach((n) => dash.draw(n));
  [["#f-minq", "minq"], ["#f-minsold", "minsold"]].forEach(([sel, k]) => { const s = document.querySelector(sel); if (!s) return; WOW[k] = +s.value; s.addEventListener("change", () => { WOW[k] = +s.value; flipRedraw(); }); });
  // "Fewest listings": one setting for Flip scanner, Opportunity map, Crafting and Market (user 2027-01-01); a name typed in the table's own filter finds every item
  const MINSEL = document.querySelectorAll("select[data-minlist]");
  const MIN_REDRAW = ["margin_rows", "margin_note", "ch_margins", "movers_all", "ch_movers", "supply_rows", "ch_supply", "sell_rows", "ch_sell", "lv_rows", "lv_note"];
  MINSEL.forEach((s) => s.addEventListener("change", () => { WOW.minlist = +s.value; MINSEL.forEach((x) => { x.value = s.value; }); flipRedraw(); MIN_REDRAW.forEach((n) => dash.draw(n)); }));
  const listed = (key) => (r) => !!(TV[key] && TV[key].q) || (r.n || 0) >= WOW.minlist;
  // the top rows of a ranked list, after the listings and category filters: n rows, or n up and n down; everything while filtering by name
  const topRows = (key, rows, n) => {
    if (TV[key] && TV[key].q) return rows;
    const ok = rows.filter((r) => listed(key)(r) && catOk(r.id));
    return ok.length && ok[0].dir ? [...ok.filter((r) => r.dir === "up").slice(0, n), ...ok.filter((r) => r.dir === "down").slice(0, n)] : ok.slice(0, n);
  };
  dash.draw("flip_rows", (tb) => {
    if (!ready(tb, ["flip_view"])) return;
    const rows = tv("flip", rowsOf("flip_view").filter(flipOk), [(r) => r.name, (r) => r.wall, (r) => r.cost, (r) => r.ref, (r) => r.profit, (r) => r.roi, (r) => r.units, (r) => r.total, (r) => r.share, (r) => r.sold_day, (r) => r.min], (r) => r.name);
    tb.replaceChildren(...rows.map((r) => reg(r, tr(r.id, [nameCell(r.name, r.id), U.coin(r.wall), U.coin(r.cost), U.coin(r.ref), U.coin(r.profit, { signed: true, tone: true }), pctNode(r.roi), U.num(r.units),
      U.coin(r.total, { signed: true, tone: true }), U.pct(r.share), soldCell(r.sold_day, r.id), U.coin(r.min)], r.id))));
    if (rows.length) tb.append(totRow(GSUM.flip(rows)));
  });
  dash.draw("flip_note", (el) => {
    const d = D("flip_view");
    if (d.status !== "ok") { el.textContent = ""; return; }
    const hidden = d.data.length - d.data.filter(flipOk).length, scan = d.data.some((r) => r.src === "scan");
    el.textContent = scan ? "" : "Hourly prices: cheap units may be gone. Scan the AH in game for fresh flips.";
  });
  dash.draw("writ_rows", (tb) => {
    if (!ready(tb, ["writ_view"])) return;
    const rows = tv("writ", rowsOf("writ_view"), [(r) => r.name, (r) => r.price, (r) => r.n, (r) => r.writ_price, (r) => r.writ_n, (r) => r.craft_cost, (r) => r.sold_day, (r) => r.writ_sold], (r) => r.name);
    tb.replaceChildren(...rows.map((r) => tr(r.id, [nameCell(r.name, r.id), r.price == null ? "not listed" : U.coin(r.price), U.num(r.n), r.writ_price == null ? "not listed" : U.coin(r.writ_price), U.num(r.writ_n),
      r.craft_cost == null ? "—" : U.coin(r.craft_cost), r.sold_day == null ? "—" : U.num(r.sold_day, 1), r.writ_sold == null ? "—" : U.num(r.writ_sold, 1)], r.id)));
  });
  dash.draw("writ_note", (el) => {
    const d = D("writ_view");
    if (d.status !== "ok") { el.textContent = ""; return; }
    el.textContent = d.data.length ? ""
      : "No writ items found yet.";
  });

  // ---------- Guides > Food buffs ----------
  WOW.foodStat = ""; WOW.foodFish = "";
  [["#foodstat", "foodStat"], ["#foodfish", "foodFish"]].forEach(([sel, k]) => { const s = document.querySelector(sel); if (s) s.addEventListener("change", () => { WOW[k] = s.value; redrawTable("food"); }); });
  const fishWhen = (f) => {
    if (!f) return null;
    if (f.season) return tn((f.season === "summer" ? "Summer" : "Winter") + (f.on ? ", in season" : ", out of season"), f.on ? "up" : "down");
    if (f.time) return tn(f.time === "night" ? "Mostly at night" : "Mostly by day");
    return null;
  };
  const whereCell = (f) => {
    const w = el$("span", "", f.where); w.title = "Sources: " + f.src;
    const b = fishWhen(f); if (b) { const s = el$("span", "sm"); s.append(" · ", b); w.append(s); }
    return w;
  };
  const fishSkill = (f) => { if (f.nomiss == null) return tn("Not fished"); const s = el$("span", "", U.num(f.nomiss)); s.title = "To cast: " + (f.cast == null ? "unknown" : U.num(f.cast)) + " · no misses: " + U.num(f.nomiss); return s; };
  const madeFrom = (rg) => {
    const w = el$("span");
    rg.forEach((x, i) => { if (i) w.append(", "); const s = el$("span", "", x.name + " ×" + x.q); s.title = x.min == null ? "Not listed now" : "Lowest now " + U.coinText(x.min) + " each"; w.append(s); });
    return w;
  };
  const buffKey = (r) => r.stat.padEnd(20) + String(Math.round(r.val * 10)).padStart(6, "0");
  dash.draw("food_rows", (tb) => {
    if (!ready(tb, ["food_view"])) return;
    const all = rowsOf("food_view"), sel = document.querySelector("#foodstat");
    if (sel && sel.options.length === 1) [...new Set(all.map((r) => r.stat))].forEach((st) => { const o = el$("option", "", st); o.value = st; sel.append(o); });
    const base = all.filter((r) => (!WOW.foodStat || r.stat === WOW.foodStat) && (!WOW.foodFish || r.fish));
    const rows = tv("food", base, [(r) => r.name, buffKey, (r) => r.cook, (r) => r.rg.map((x) => x.name).join(", "), (r) => r.cost, (r) => r.price, (r) => r.margin, (r) => (r.fish ? r.fish.name : null), (r) => (r.fish ? r.fish.where : null), (r) => (r.fish ? r.fish.nomiss : null)],
      (r) => r.name + " " + r.buff + " " + (r.fish ? r.fish.name + " " + r.fish.where : ""));
    tb.replaceChildren(...rows.map((r) => {
      const buff = el$("span", "", r.buff); buff.title = r.stat;
      let cost = U.coin(r.cost); if (r.cost == null && r.missing.length) { cost = tn("—"); cost.title = "Not listed now: " + r.missing.join(", "); }
      return tr(r.k, [nameCell(r.name, r.id), buff, U.num(r.cook), madeFrom(r.rg), cost, r.price == null ? "not listed" : U.coin(r.price), U.coin(r.margin, { signed: true, tone: true }),
        r.fish ? nameCell(r.fish.name, r.fish.id) : "—", r.fish ? whereCell(r.fish) : "—", r.fish ? fishSkill(r.fish) : "—"], r.id);
    }));
  });
  dash.draw("food_note", (el) => { const d = D("food_view"); el.textContent = d.status === "ok" && !d.data.length ? "No food list found yet." : ""; });
  dash.draw("fish_rows", (tb) => {
    if (!ready(tb, ["fish_view"])) return;
    const rows = tv("fish", rowsOf("fish_view"), [(r) => r.name, (r) => r.used, (r) => r.water, (r) => r.where, (r) => r.cast, (r) => r.nomiss, (r) => r.season || r.time, (r) => r.min], (r) => r.name + " " + r.where + " " + r.used);
    tb.replaceChildren(...rows.map((r) => { const ws = el$("span", "", r.where); ws.title = "Sources: " + r.src;
      return tr(r.id, [nameCell(r.name, r.id), r.used || "—", r.water, ws, r.cast == null ? "—" : U.num(r.cast), r.nomiss == null ? "—" : U.num(r.nomiss), fishWhen(r) || "—", r.min == null ? "not listed" : U.coin(r.min)], r.id); }));
  });

  // ---------- Blackrock Capital: the joint fund on one character (investors in Legacy.lua) ----------
  const fundMeta = () => rowsOf("fund_saved").find((r) => r.kind === "meta");
  const iname = (id) => { const n = rowsOf("names").find((r) => r.id === id); return n ? n.name : "Item " + id; };
  dash.draw("fund_note", (el) => {
    el.textContent = "";
    if (!rowsOf("gamedb").length) { el.textContent = "Waiting for your game file."; return; }
    const m = fundMeta(); if (!m) { el.textContent = "No fund in the game file yet: /reload in game once."; return; }
    const S = rowsOf("fund_sum")[0];
    if (S && !S.seen) el.textContent = m.char.replace(/-PvP$/, "") + " has not been seen by the addon yet: log in on it once.";
  });
  dash.draw("fund_tiles", (el) => {
    const S = rowsOf("fund_sum")[0];
    if (!S) { el.replaceChildren(); return; }
    const tile = (label, big, sub, title) => { const t = el$("div", "tile"); if (title) t.title = title; const b = el$("b", "big"); b.append(big); t.append(el$("span", "lbl", label), b); if (sub) { const s2 = el$("span", "sm"); s2.append(...[].concat(sub)); t.append(s2); } return t; };
    const out = [
      tile("Fund value", gold(S.nav), ["gold ", gold(S.gold), " · items ", gold(S.items)], "Gold on " + S.char.replace(/-PvP$/, "") + " + its items at today's lowest price, after the 5% cut" + (S.at ? " · read " + U.when(S.at) : "")),
      tile("Result", goldS(S.result), [(S.multiple == null ? "—" : S.multiple.toFixed(2) + "x") + " of ", gold(S.paid), " paid in"], "Fund value − everything paid in, before the management fee"),
      tile("Management fee · " + U.pct(S.feeRate, false), gold(S.fee), ["investors: ", goldS(S.netResult), " · " + (S.netMultiple == null ? "—" : S.netMultiple.toFixed(2) + "x")], U.pct(S.feeRate, false) + " of the profit, only when there is profit. Investors share what is left"),
      // deposits (user 2026-12-08): already out of the fund's gold; lost for good when a listing expires or is cancelled
      tile("Deposits lost", goldS(-(S.depLost || 0)), ["on the AH now: ", gold(S.depRisk || 0)], "Deposits lost on listings that expired or were cancelled. \"On the AH now\" is the deposit on what is listed: back if it sells, lost if it expires or is cancelled. Both are already out of the fund's gold"),
    ];
    el.replaceChildren(...out);
  });
  // fund value over time: cash (paid in − bought + sold) + items held, at each snapshot's lowest price after the 5% cut
  const ymdLocal = (t) => { const d = new Date(t), z = (n) => String(n).padStart(2, "0"); return d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate()); };
  const hmLocal = (t) => { const d = new Date(t), z = (n) => String(n).padStart(2, "0"); return z(d.getHours()) + ":" + z(d.getMinutes()); };
  dash.draw("ch_fund", (el) => {
    if (!ready(el, ["fund_sum", "ledger_fund", "fund_saved", "hist", "snaps"])) return;
    const m = fundMeta(), S = rowsOf("fund_sum")[0];
    if (!m || !S || !S.paid) return U.empty(el, m ? "No money paid in yet." : "No fund in the game file yet.");
    const toT = (date, time) => new Date(date + "T" + (time || "12:00") + ":00").getTime();
    const ev = rowsOf("ledger_fund").map((l) => ({ t: toT(l.date, l.time), how: l.how, id: l.item_id, q: l.qty, u: l.unit }))
      .concat(rowsOf("deposits_fund").filter((d) => d.kind === "lost" && d.dep > 0).map((d) => ({ t: toT(d.date, d.time), how: "deposit", q: 1, u: d.dep }))).sort((a, b) => a.t - b.t);
    // every investor counts from the fund's start, whenever the gold arrived (user 2026-12-08)
    const inv = rowsOf("fund_saved").filter((r) => r.kind === "inv").map((r) => ({ t: toT(m.start || r.date, "00:00"), v: r.paid })).sort((a, b) => a.t - b.t);
    const snaps = rowsOf("snaps"), byId = new Map(rowsOf("hist").map((r) => [r.id, r]));
    const start = Math.min(toT(m.start, "00:00"), inv.length ? inv[0].t : Infinity), now = Date.now();
    const priceAt = (id, k) => { const h = byId.get(id); if (!h) return null; for (let i = k; i >= 0; i--) if (h.m[i] != null) return h.m[i]; return null; };
    // value at time t: cash (paid in − bought + sold) + items held at the lowest price of the last snapshot then, after the 5% cut
    const at = (t) => {
      let k = -1; while (k + 1 < snaps.length && snaps[k + 1].t <= t) k++;
      let cash = 0, items = 0; const H = new Map();
      for (const r of inv) if (r.t <= t) cash += r.v;
      const p = cash;
      for (const e of ev) {
        if (e.t > t) break;
        if (e.how === "deposit") cash -= e.u;
        else if (e.how === "bought" || e.how === "buyback") { cash -= e.q * e.u; H.set(e.id, (H.get(e.id) || 0) + e.q); }
        else if (e.how === "collected") H.set(e.id, (H.get(e.id) || 0) + e.q);
        else { cash += e.q * e.u; H.set(e.id, (H.get(e.id) || 0) - e.q); }
      }
      for (const [id, q] of H) { if (q <= 0) continue; const pr = k < 0 ? null : priceAt(id, k); items += q * Math.round((pr == null ? 0 : pr) * 0.95); }
      return { paid: p, val: cash + items };
    };
    // one point per week (user 2026-12-07): Week 1 = the fund's start, Week 2 = the next Monday 00:00, and so on; last point = now (today's fund value)
    const pts = [{ label: "Week 1", t: start, paid: at(start).paid, val: at(start).paid }];
    const mon = new Date(start); mon.setHours(0, 0, 0, 0); mon.setDate(mon.getDate() + 7 - ((mon.getDay() + 6) % 7));
    for (let w = 2; mon.getTime() <= now; w++) { const t = mon.getTime(), v = at(t - 1); pts.push({ label: "Week " + w, t: t, paid: v.paid, val: v.val }); mon.setDate(mon.getDate() + 7); }
    pts.push({ label: "Now", t: now, paid: S.paid, val: S.nav });
    const W = Math.max(280, el.clientWidth || 600), Hh = 260, M = { l: 56, r: 20, t: 16, b: 44 };
    const x = d3.scalePoint(pts.map((p, i) => i), [M.l, W - M.r]).padding(0.4);
    const hi = d3.max(pts, (p) => Math.max(p.paid, p.val)) * 1.1 || 1, y = d3.scaleLinear([0, hi], [Hh - M.b, M.t]).nice(5);
    const svg = d3.create("svg").attr("class", "wow-chart").attr("width", W).attr("height", Hh).attr("viewBox", [0, 0, W, Hh]).attr("role", "img").attr("aria-label", "Fund value per week against everything paid in");
    svg.append("g").attr("class", "axis").attr("transform", "translate(" + M.l + ",0)").call(d3.axisLeft(y).ticks(5).tickFormat(U.short).tickSize(-(W - M.l - M.r))).call((g) => g.select(".domain").remove()).call((g) => g.selectAll(".tick line").attr("stroke-opacity", 0.15));
    const xa = svg.append("g").attr("class", "axis").attr("transform", "translate(0," + (Hh - M.b) + ")");
    pts.forEach((p, i) => {
      xa.append("text").attr("x", x(i)).attr("y", 18).attr("text-anchor", "middle").attr("fill", "currentColor").attr("font-size", 12).text(p.label);
      xa.append("text").attr("x", x(i)).attr("y", 33).attr("text-anchor", "middle").attr("fill", "currentColor").attr("opacity", 0.65).attr("font-size", 11).text(p.label === "Now" ? ymdLocal(p.t) + " " + hmLocal(p.t) : ymdLocal(p.t));
    });
    const series = [{ key: "paid", label: "Paid in", color: "#e6c35c" }, { key: "val", label: "Fund value", color: U.pal[0] }];
    series.forEach((s) => {
      svg.append("path").attr("fill", "none").attr("stroke", s.color).attr("stroke-width", 2.2).attr("d", d3.line((p, i) => x(i), (p) => y(p[s.key]))(pts));
      pts.forEach((p, i) => svg.append("circle").attr("cx", x(i)).attr("cy", y(p[s.key])).attr("r", 4).attr("fill", s.color)
        .append("title").text(p.label + " · " + ymdLocal(p.t) + (p.label === "Now" ? " " + hmLocal(p.t) : "") + "\nFund value: " + U.coinText(p.val) + "\nPaid in: " + U.coinText(p.paid) + "\nMultiple: " + (p.paid ? (p.val / p.paid).toFixed(2) + "x" : "—")));
    });
    const leg = el$("div", "legend");
    series.forEach((s) => { const it = el$("span", "lg"); it.title = s.key === "paid" ? "Everything the investors have paid in (Legacy.lua)" : "Gold + items at that time's lowest price, after the 5% cut; Now = today's fund value"; const sw = el$("i"); sw.style.cssText = "display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;background:" + s.color; it.append(sw, s.label); it.style.marginRight = "14px"; leg.append(it); });
    el.replaceChildren(leg, svg.node());
  });
  dash.draw("fpos_rows", (tb) => {
    if (!ready(tb, ["fund_pos"])) return;
    const rows = tv("fpos", rowsOf("fund_pos"), [(r) => iname(r.id), (r) => r.qty, (r) => r.bought, (r) => r.avg, (r) => r.low, (r) => (r.qty > 0 ? breakEven(r.avg) : null), (r) => r.cost, (r) => r.sold, (r) => r.received, (r) => r.worth, (r) => r.realized, (r) => r.unrealized], (r) => iname(r.id));
    if (!rows.length) { tb.replaceChildren(); const td = el$("td", "muted", fundMeta() ? "No items yet." : ""); td.colSpan = 12; const r0 = el$("tr"); r0.append(td); tb.append(r0); return; }
    tb.replaceChildren(...rows.map((r) => tr(r.id, [nameCell(iname(r.id), r.id), U.num(r.qty), r.bought ? U.num(r.bought) : "—", r.avg == null ? "—" : gold(r.avg), r.low == null ? "not listed" : gold(r.low), beCell(r.qty > 0 ? breakEven(r.avg) : null, r.low), r.cost ? gold(r.cost) : "—", r.sold ? U.num(r.sold) : "—", r.received ? gold(r.received) : "—", gold(r.worth), goldS(r.realized), r.qty > 0 ? goldS(r.unrealized) : "—"], r.id)));
    const sum = (f) => rows.reduce((a, r) => a + (f(r) || 0), 0);
    tb.append(totRow(["Total (" + rows.length + " items)", U.num(sum((r) => r.qty)), U.num(sum((r) => r.bought)), "", "", "", gold(sum((r) => r.cost)), U.num(sum((r) => r.sold)), gold(sum((r) => r.received)), gold(sum((r) => r.worth)), goldS(sum((r) => r.realized)), goldS(sum((r) => r.unrealized))]));
  });
  dash.draw("finv_rows", (tb) => {
    if (!ready(tb, ["fund_inv"])) return;
    const rows = tv("finv", rowsOf("fund_inv"), [(r) => r.name, (r) => r.date || "", (r) => r.paid, (r) => r.share, (r) => r.value, (r) => r.gain], (r) => r.name);
    tb.replaceChildren(...rows.map((r) => tr(r.id, [r.name, r.date || "—", gold(r.paid), U.pct(r.share, false), gold(r.value), goldS(r.gain)])));
    if (rows.length) { const sum = (f) => rows.reduce((a, r) => a + f(r), 0); tb.append(totRow(["Total (" + rows.length + ")", "", gold(sum((r) => r.paid)), "100.0%", gold(sum((r) => r.value)), goldS(sum((r) => r.gain))])); }
  });
  dash.draw("fcash_rows", (tb) => {
    if (!ready(tb, ["fund_cash"])) return;
    const rows = rowsOf("fund_cash");
    if (!rows.length) { tb.replaceChildren(); return; }
    tb.replaceChildren(...rows.map((r) => { const l = el$("span", "", r.label + (r.est ? " *" : "")); l.title = r.tip || ""; return tr(r.id, [l, r.id === "in" ? gold(r.v) : goldS(r.v)]); }));
    const t = el$("span", "", "Gold now"), last = totRow([t, gold(rows[0].gold)]);
    t.title = "Satus's gold now. Of what was bought, " + U.coinText(rows[0].reinvested) + " came from reinvested sales";
    tb.append(last);
  });
  dash.draw("ftr_rows", (tb) => {
    if (!ready(tb, ["ledger_fund", "fund_saved", "deposits_fund"])) return;
    const m = fundMeta();
    const base = rowsOf("ledger_fund").map((r) => Object.assign({}, r, { key: r.id, id: r.item_id }))
      // expired / cancelled listings, with the deposit lost per unit and in total (unknown deposits show "?")
      .concat(rowsOf("deposits_fund").filter((d) => d.kind === "lost").map((d) => ({ key: d.id, id: d.item_id, item: d.item, how: d.how, qty: d.qty, unit: d.unit, date: d.date, time: d.time, dep: true })));
    const when = (r) => r.date + (r.time ? " " + r.time : "");
    // profit per sale: what came in (after the 5% cut; vendor sales have none) minus the fund's average cost per unit of that item
    // at the time of the sale (purchases and buybacks before it, in time order); units sold beyond what was bought cost nothing (made by the fund)
    const pos = new Map();
    [...base].sort((a, b) => when(a).localeCompare(when(b)) || ((a.how === "bought" || a.how === "buyback") ? -1 : 1)).forEach((r) => {
      const p = pos.get(r.id) || { u: 0, c: 0 }; pos.set(r.id, p);
      if (r.dep) { r.profit = r.unit == null ? null : -r.unit * r.qty; return; }
      if (r.how === "bought" || r.how === "buyback") { p.u += r.qty; p.c += r.unit * r.qty; return; }
      if (r.how !== "sold" && r.how !== "vendored") return;
      const avg = p.u > 0 ? p.c / p.u : 0, covered = Math.min(r.qty, p.u), cost = avg * covered;
      r.avgCost = p.u > 0 ? avg : null; r.cost = cost; r.free = r.qty - covered; r.profit = r.unit * r.qty - cost;
      p.c -= cost; p.u -= covered;
    });
    const rows = tv("ftr", base.sort((a, b) => when(b).localeCompare(when(a))), [when, (r) => r.how, (r) => r.item, (r) => r.qty, (r) => r.unit, (r) => r.unit * r.qty, (r) => r.profit], (r) => r.item + " " + r.how);
    if (!rows.length) { const td = el$("td", "muted", m ? "No trades yet." : ""); td.colSpan = 7; const r0 = el$("tr"); r0.append(td); tb.replaceChildren(r0); return; }
    const TY = { bought: "Bought", sold: "Sold", vendored: "Vendored", buyback: "Bought back", expired: "Expired", cancelled: "Cancelled" };
    const kindCell = (r) => { const k = el$("span", "kind", TY[r.how] || r.how); if (r.src !== "hand") return k; const w = el$("span"); w.append(k, " ", el$("span", "muted", "typed in")); return w; };
    tb.replaceChildren(...rows.map((r) => {
      const cells = r.dep ? (() => { const a = el$("span", "", r.unit == null ? "?" : ""), b = el$("span", "", r.unit == null ? "?" : "");
        if (r.unit != null) { a.append(gold(r.unit)); b.append(goldS(-r.unit * r.qty)); }
        a.title = b.title = r.unit == null ? "Deposit unknown (posted before addon v0.5.8 and no sale mail of this item yet)" : "Deposit lost: per unit and in total"; return [a, b]; })()
        : [gold(r.unit), gold(r.unit * r.qty)];
      const pc = r.profit == null ? (r.dep ? "?" : "—") : (() => { const w = el$("span", "", ""); w.append(goldS(r.profit));
        if (r.dep) w.title = "Deposit lost on this listing";
        else { const rec = r.unit * r.qty; w.title = "Received " + U.coinText(rec) + (r.how === "sold" ? " (after the 5% cut)" : " (vendor, no cut)") + "\nCost " + U.coinText(r.cost) + (r.avgCost != null ? " (avg buy " + U.coinText(r.avgCost) + " each)" : "") + (r.free ? "\n" + U.num(r.free) + " unit(s) not bought by the fund: no cost" : "") + (r.cost > 0 ? "\nMargin " + U.pct(r.profit / r.cost, true) : ""); }
        w.querySelectorAll("[title]").forEach((e) => e.removeAttribute("title")); return w; })();
      const t = tr(r.key, [when(r), kindCell(r), nameCell(r.item, r.id), U.num(r.qty)].concat(cells, [pc]), r.id); t.classList.add(r.how === "sold" || r.how === "vendored" ? "lg-sell" : "lg-buy"); return t; }));
    const P = (f) => rows.filter(f).reduce((a, r) => a + (r.profit || 0), 0), tp = el$("span", "", ""); tp.append(goldS(P((r) => r.profit != null)));
    tp.querySelectorAll("[title]").forEach((e) => e.removeAttribute("title")); tp.title = "Sales " + U.coinText(P((r) => !r.dep && r.profit != null)) + " · deposits lost " + U.coinText(-P((r) => r.dep));
    tb.append(totRow(["Total (" + rows.length + " trades)", "", "", "", "", "", tp]));
  });

  // ---------- Guides > Campsite stations ----------
  WOW.campProf = "";
  { const s = document.querySelector("#campprof"); if (s) s.addEventListener("change", () => { WOW.campProf = s.value; redrawTable("camp"); }); }
  dash.draw("camp_rows", (tb) => {
    if (!ready(tb, ["camp_view"])) return;
    const all = rowsOf("camp_view"), sel = document.querySelector("#campprof");
    if (sel && sel.options.length === 1) [...new Set(all.map((r) => r.prof))].forEach((p) => { const o = el$("option", "", p); o.value = p; sel.append(o); });
    const rows = tv("camp", all.filter((r) => !WOW.campProf || r.prof === WOW.campProf), [(r) => r.prof, (r) => r.tier, (r) => r.name, (r) => r.skill, (r) => r.from, (r) => r.where, (r) => r.rg.map((x) => x.name).join(", "), (r) => r.cost, (r) => r.price, (r) => r.margin, (r) => r.effect],
      (r) => r.prof + " " + r.name + " " + r.from + " " + r.where + " " + r.effect);
    tb.replaceChildren(...rows.map((r) => {
      let cost = U.coin(r.cost); if (r.cost == null && r.missing.length) { cost = tn("—"); cost.title = "Not listed now: " + r.missing.join(", "); }
      return tr(r.k, [r.prof, U.num(r.tier), nameCell(r.name, r.id), U.num(r.skill), r.from, r.where, madeFrom(r.rg), cost, r.price == null ? "not listed" : U.coin(r.price), U.coin(r.margin, { signed: true, tone: true }), r.effect], r.id);
    }));
  });
  dash.draw("camp_note", (el) => { const d = D("camp_view"); el.textContent = d.status === "ok" && !d.data.length ? "No station list found yet." : ""; });

  // ---------- price by time of day ----------
  // from hourly.json: every snapshot of the last 28 days (the price history itself is thinned, which favoured some hours)
  const hourProfile = (id) => {
    const r = rowsOf("hourly").find((x) => x.id === id); if (!r) return null;
    const off = -new Date().getTimezoneOffset() / 60, byH = new Map();
    for (let u = 0; u < 24; u++) if (r.c[u] && r.m[u] != null) byH.set(((u + off) % 24 + 24) % 24, { m: r.m[u], c: r.c[u] });
    return byH;
  };
  dash.draw("ch_hour", (el) => {
    if (!ready(el, ["hourly"])) return;
    if (waitSel()) return;
    const byH = hourProfile(WOW.id);
    if (!byH || byH.size < 2) return U.empty(el, "Needs snapshots from more hours of the day.");
    let w = 0, sum = 0; byH.forEach((x) => { w += x.c; sum += x.m * x.c; });
    const mean = sum / w;
    const rows = [...byH].sort((x, y) => x[0] - y[0]).map(([h, x]) => ({ label: String(h).padStart(2, "0") + ":00", v: x.m / mean - 1, color: x.m < mean ? "var(--color-ok)" : "var(--color-bad)", tip: [el$("div", "", String(h).padStart(2, "0") + ":00 · " + x.c + " snapshot(s)"), (() => { const d = el$("div", "", "Average lowest buyout "); d.append(U.coin(x.m, { trim: false })); return d; })()] }));
    U.hbar(el, rows, { fmt: (v) => U.pct(v, true), aria: "Average price by hour of day against the item's average", empty: "" });
  });
  dash.draw("hour_note", (el) => {
    if (D("hourly").status !== "ok" || waitSel()) { el.textContent = ""; return; }
    const byH = hourProfile(WOW.id);
    if (!byH) { el.textContent = ""; return; }
    let n = 0; byH.forEach((x) => { n += x.c; });
    el.textContent = byH.size < 2 ? "Needs snapshots from more hours of the day." : n < 48 || byH.size < 12 ? "Too little data yet (" + n + " snapshots)." : "";
  });

  // ---------- best time to buy and sell: one chart at a time, by hour, weekday or day by day ----------
  document.querySelectorAll("[data-when]").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("[data-when]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    document.querySelectorAll("[data-whenbox]").forEach((x) => x.classList.toggle("off", x.dataset.whenbox !== b.dataset.when));
    ["ch_hour", "hour_note", "ch_week", "week_note", "ch_dayext", "dayext_note"].forEach((n) => dash.draw(n));
  }));

  // ---------- price by day of the week (this item from data/daily, all items from weekday.json) ----------
  // each day's mean lowest buyout against the median of the item's days within 3 days either side; bars are centred on the week
  WOW.wkMode = "item";
  document.querySelectorAll("[data-wkmode]").forEach((b) => b.addEventListener("click", () => {
    WOW.wkMode = b.dataset.wkmode;
    document.querySelectorAll("[data-wkmode]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    dash.draw("ch_week"); dash.draw("week_note");
  }));
  const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const wdOf = (d) => { const [y, m, dd] = d.split("-").map(Number); return (new Date(y, m - 1, dd).getDay() + 6) % 7; };
  const weekProfile = () => {
    if (WOW.wkMode === "all") {
      if (D("weekday").status !== "ok") return null;
      return rowsOf("weekday").map((r) => ({ wd: r.wd, dev: r.dev, n: r.days, items: r.items, price: null }));
    }
    if (WOW.id == null) return null;
    const rows = dayxRows(WOW.id); if (rows === null) return null;
    const out = WD.map((_, w) => ({ wd: w, devs: [], prices: [] }));
    rows.forEach((r) => { if (r[9] == null) return; const o = out[wdOf(r[0])]; o.devs.push(r[9]); o.prices.push(r[8]); });
    return out.map((o) => ({ wd: o.wd, dev: o.devs.length ? o.devs.reduce((a, b) => a + b, 0) / o.devs.length : null, n: o.devs.length, price: o.prices.length ? Math.round(o.prices.reduce((a, b) => a + b, 0) / o.prices.length) : null }));
  };
  const weekBest = (P) => {
    const ok = P.filter((p) => p.dev != null); if (ok.length < 7) return null;
    const mean = ok.reduce((a, p) => a + p.dev, 0) / ok.length;
    const c = ok.map((p) => Object.assign({}, p, { v: p.dev - mean }));
    const buy = c.reduce((a, p) => (p.v < a.v ? p : a)), sell = c.reduce((a, p) => (p.v > a.v ? p : a));
    return { c: c, buy: buy, sell: sell, spread: sell.v - buy.v };
  };
  dash.draw("ch_week", (el) => {
    if (WOW.wkMode === "item" && waitSel()) return;
    const P = weekProfile();
    if (P === null) return U.empty(el, "Loading…");
    const B = weekBest(P);
    if (!B) return U.empty(el, "Needs every day of the week with enough snapshots.");
    const all = WOW.wkMode === "all", flat = B.spread < 0.01;
    const rows = B.c.map((p) => {
      const tag = flat ? "" : p === B.buy ? " · buy" : p === B.sell ? " · sell" : "";
      const tip = [el$("div", "", WD[p.wd] + " · " + (all ? "median of " + U.num(p.items) + " items over " + p.n + " day(s)" : p.n + " day(s)"))];
      if (p.price != null) { const d = el$("div", "", "Average lowest buyout "); d.append(U.coin(p.price, { trim: false })); tip.push(d); }
      return { label: WD[p.wd] + tag, v: p.v, color: p.v < 0 ? "var(--color-ok)" : "var(--color-bad)", tip: tip };
    });
    U.hbar(el, rows, { fmt: (v) => U.pct(v, true), aria: "Price by day of the week against the week's average" + (all ? ", all items" : ""), empty: "" });
  });
  dash.draw("week_note", (el) => {
    el.textContent = ""; el.title = "";
    if (WOW.wkMode === "item" && WOW.id == null) return;
    const P = weekProfile(); if (!P) return;
    const B = weekBest(P); if (!B) return;
    const minN = Math.min(...P.map((p) => p.n));
    el.textContent = (B.spread < 0.01 ? "Under 1% between days: no best day" : "Best to buy " + WD[B.buy.wd] + " (" + U.pct(B.buy.v, true) + ") · best to sell " + WD[B.sell.wd] + " (+" + U.pct(B.sell.v, false) + ")")
      + (minN < 3 ? " · only " + minN + " day(s) behind some weekdays" : "");
    el.title = "Each day's average lowest buyout against the days around it (trend removed), Stockholm days";
  });

  // ---------- day by day: when was it cheapest / dearest (data/daily/<id % 64>.json, loaded when an item is picked) ----------
  // row: [YYYY-MM-DD (Stockholm), low, low minute, low ties, high, high minute, high ties, snapshots]
  const DAYX = {};
  const dayxRows = (id) => {
    const k = id % 64;
    if (DAYX[k] === undefined) {
      DAYX[k] = null;
      const snaps = rowsOf("snaps"), v = snaps.length ? snaps[snaps.length - 1].t : Date.now();
      fetch("data/daily/" + k + ".json?v=" + v).then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((j) => { DAYX[k] = j; dash.draw("ch_dayext"); dash.draw("dayext_note"); dash.draw("ch_week"); dash.draw("week_note"); });
    }
    return DAYX[k] === null ? null : (DAYX[k][String(id)] || []);
  };
  const SWING = 0.03;   // below a 3% gap between the day's lowest and highest the "when" means little
  const dxHM = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  const dxDay = (d) => { const [y, mo, da] = d.split("-").map(Number); return new Date(y, mo - 1, da).getTime(); };
  dash.draw("ch_dayext", (el) => {
    if (waitSel()) return;
    const rows = dayxRows(WOW.id);
    if (rows === null) return U.empty(el, "Loading…");
    if (!rows.length) return U.empty(el, "Needs at least 6 snapshots on a day.");
    const P = (r, lo) => ({ t: dxDay(r[0]), v: (lo ? r[2] : r[5]) / 60, r: r, lo: lo });
    const ties = (n) => (n ? " (+" + n + " more time" + (n > 1 ? "s" : "") + " at this price)" : "");
    const extra = (p) => {
      const r = p.r, sw = r[1] ? (r[4] - r[1]) / r[1] : 0;
      const out = [" · "]; out.push(U.coin(p.lo ? r[1] : r[4], { trim: false }));
      out.push(p.lo ? ties(r[3]) : ties(r[6]));
      if (p.lo) out.push(" · spread " + U.pct(sw, false) + (sw < SWING ? ", barely moved" : "") + " · " + r[7] + " snapshots");
      return out;
    };
    U.lineChart(el, [
      { label: "Cheapest hour", tip: "Lowest at", color: "var(--color-ok)", pts: rows.map((r) => P(r, true)) },
      { label: "Dearest hour", tip: "Highest at", color: "var(--color-bad)", pts: rows.map((r) => P(r, false)) },
    ], [], { raw: true, dayhead: true, ydomain: [0, 24], yticks: [0, 6, 12, 18, 24], yfmt: (v) => String(Math.round(v)).padStart(2, "0") + ":00",
      tipfmt: (v) => dxHM(Math.round(v * 60)), tipextra: extra, height: 240, aria: "Hour of the day's lowest and highest price, day by day" });
  });
  dash.draw("dayext_note", (el) => {
    el.textContent = "";
    if (waitSel()) return;
    const rows = dayxRows(WOW.id); if (!rows || !rows.length) return;
    const real = rows.filter((r) => r[1] && (r[4] - r[1]) / r[1] >= SWING);
    if (real.length < 3) { el.textContent = "Too few days with a 3%+ swing yet (" + real.length + " of " + rows.length + ")."; return; }
    const top = (i) => { const c = new Array(24).fill(0); real.forEach((r) => c[Math.floor(r[i] / 60)]++); const h = c.indexOf(Math.max(...c)); return [h, c[h]]; };
    const [lh, ln] = top(2), [hh, hn] = top(5), f = (h) => String(h).padStart(2, "0") + ":00-" + String((h + 1) % 24).padStart(2, "0") + ":00";
    el.textContent = "Cheapest most often " + f(lh) + " (" + ln + " of " + real.length + " days) · dearest most often " + f(hh) + " (" + hn + " of " + real.length + " days)";
    el.title = "Days where the highest was at least 3% above the lowest; Stockholm time";
  });

  // ---------- suggestions ----------
  dash.draw("daily_note", (el) => {
    const d = D("notes");
    if (d.status === "error") { el.textContent = "The note failed to load."; return; }
    const n = d.status === "ok" ? d.data.find((r) => r.id === "latest") || d.data[0] : null;
    el.textContent = n && n.text ? n.text + (n.date ? "  (" + n.date + ")" : "") : "No note yet.";
  });
  dash.draw("buywatch_rows", (tb) => {
    if (!ready(tb, ["buywatch"])) return;
    tb.replaceChildren(...tv("buy", topRows("buy", rowsOf("buywatch"), 15), [(r) => r.name, (r) => r.now, (r) => r.avg7, (r) => r.dev7, (r) => r.chg24, (r) => r.supply24, (r) => r.sold_day], (r) => r.name).map((r) => tr(r.id, [nameCell(r.name, r.id), U.coin(r.now), U.coin(r.avg7), devCell(r.id, r.dev7), r.chg24 == null ? "—" : pctNode(r.chg24),
      r.supply24 == null ? "—" : pctNode(r.supply24), soldCell(r.sold_day, r.id)], r.id)));
  });
  dash.draw("buywatch_note", (el) => {
    if (D("buywatch").status !== "ok") { el.textContent = ""; return; }
    const hasAvg = rowsOf("trends").some((t) => t.dev7 != null);
    el.textContent = D("buywatch").data.length ? "" : hasAvg ? "No item is currently 8% or more below its normal price."
      : "Needs 4+ hourly prices over 12+ hours before the normal price exists.";
  });
  WOW.oppMode = WOW.oppMode || "cheap";
  document.querySelectorAll("[data-oppmode]").forEach((b) => b.addEventListener("click", () => {
    WOW.oppMode = b.dataset.oppmode;
    document.querySelectorAll("[data-oppmode]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    dash.draw("ch_opp"); dash.draw("opp_note");
  }));
  const oppRows = () => {
    const L = new Map(rowsOf("latest").map((r) => [r.id, r]));
    const rows = rowsOf("opportunity").filter((r) => { const l = L.get(r.id); return l && (l.q == null || l.q >= (WOW.minq == null ? 1 : WOW.minq)) && l.n >= (WOW.minlist == null ? 5 : WOW.minlist); });
    return WOW.oppMode === "all" ? rows.filter((r) => r.sold_day >= 1) : rows.filter((r) => r.dev7 <= -0.05 && r.sold_day >= 10);
  };
  dash.draw("opp_note", (el) => {
    if (!ready(el, ["opportunity", "latest"])) return;
    const all = oppRows(), inView = all.filter((r) => r.dev7 >= -0.6 && r.dev7 <= 1);
    el.textContent = all.length > inView.length ? (all.length - inView.length) + " more off the chart." : "";
  });
  dash.draw("ch_opp", (el) => {
    if (!ready(el, ["opportunity", "latest"])) return;
    const pts = oppRows().filter((r) => catOk(r.id)).filter((r) => r.dev7 >= -0.6 && r.dev7 <= 1).map((r) => ({ id: r.id, x: r.dev7, y: r.sold_day, label: r.name }));
    U.scatter(el, pts, { onPick: (r) => select(r.id, true), xfmt: (v) => U.pct(v), xlabel: "Price vs normal", ylabel: "Est. units sold per day", xdomain: WOW.oppMode === "all" ? [-0.6, 1] : [-0.6, 0.05], ylog: true, labels: 8, rank: (p) => p.y * Math.max(0, -p.x), height: 340,
      aria: "Opportunity map: price against normal and sales per day",
      empty: "No items match yet. This needs average prices and sales estimates, which build up as snapshots accumulate." });
  });

  // ---------- market ----------
  const moversRow = (r) => tr(r.id, [nameCell(r.name, r.id), U.coin(r.prev), U.coin(r.now), pctNode(r.pct), U.num(r.n)], r.id);
  dash.draw("movers_all", (tb) => { if (!ready(tb, ["movers"])) return; tb.replaceChildren(...tv("mup", topRows("mup", rowsOf("movers"), 8).slice().sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)), [(r) => r.name, (r) => r.prev, (r) => r.now, (r) => r.pct, (r) => r.n], (r) => r.name).map(moversRow)); });
  dash.draw("movers_note", (el) => {
    if (D("movers").status !== "ok") { el.textContent = ""; return; }
    el.textContent = D("movers").data.length ? "" : "Needs at least two different price snapshots. " + snapInfo().n + " so far; this fills in as Blizzard's prices change.";
  });
  dash.draw("ch_movers", (el) => {
    if (!ready(el, ["movers"])) return;
    drillChart(el, "ch_movers", topRows("", rowsOf("movers"), 8), { flat: true, val: (r) => r.pct, label: (r) => r.name, agg: "avg", cap: { top: 10, bottom: 10 }, fmt: (v) => U.pct(v, true), signed: true,
      tip: (r) => [el$("div", "", r.name), (() => { const d = el$("div", "", U.short(r.prev) + " → " + U.short(r.now) + " "); d.append(pctNode(r.pct)); return d; })()],
      aria: "Biggest price rises and drops since the previous snapshot", empty: "No price changes for this selection yet." });
  });
  dash.draw("supply_rows", (tb) => {
    if (!ready(tb, ["supply_view"])) return;
    tb.replaceChildren(...tv("sup", topRows("sup", rowsOf("supply_view"), 8), [(r) => r.name, (r) => r.qty, (r) => r.pct, (r) => r.chg24, (r) => r.now], (r) => r.name).map((r) => tr(r.id, [nameCell(r.name, r.id), U.num(r.qty), pctNode(r.pct), r.chg24 == null ? "—" : pctNode(r.chg24), U.coin(r.now)], r.id)));
  });
  dash.draw("supply_note", (el) => {
    if (D("supply_view").status !== "ok") { el.textContent = ""; return; }
    el.textContent = D("supply_view").data.length ? ""
      : "Needs a snapshot from about 24 hours back. First snapshot: " + U.when(snapInfo().first) + ".";
  });
  dash.draw("ch_supply", (el) => {
    if (!ready(el, ["supply_view"])) return;
    drillChart(el, "ch_supply", topRows("", rowsOf("supply_view"), 8), { flat: true, val: (r) => r.pct, label: (r) => r.name, agg: "avg", cap: { top: 10, bottom: 10 }, fmt: (v) => U.pct(v, true), signed: true, color: (v) => (v >= 0 ? U.pal[1] : U.pal[0]),
      tip: (r) => [el$("div", "", r.name), el$("div", "", U.num(r.qty) + " units (" + U.pct(r.pct, true) + " in 24 h)")], aria: "Change in units for sale over 24 hours", empty: "No supply changes for this selection yet." });
  });
  dash.draw("sell_rows", (tb) => {
    if (!ready(tb, ["sellthru_view"])) return;
    tb.replaceChildren(...tv("sell", topRows("sell", rowsOf("sellthru_view"), 15), [(r) => r.name, (r) => r.sold_day, (r) => r.turnover, (r) => r.days_supply, (r) => r.exp_share, (r) => r.now], (r) => r.name).map((r) => tr(r.id, [nameCell(r.name, r.id), soldCell(r.sold_day, r.id), U.coin(r.turnover), r.days_supply == null ? "—" : U.num(r.days_supply, 1), r.exp_share == null ? "—" : U.pct(r.exp_share), U.coin(r.now)], r.id)));
  });
  GSUM.exp = (rows) => ["Total", U.num(sumOf(rows, (r) => r.exp_units)), "", U.num(sumOf(rows, (r) => r.sold_units)), "", "", "", ""];
  dash.draw("exp_rows", (tb) => {
    if (!ready(tb, ["expired_view"])) return;
    const rows = tv("exp", rowsOf("expired_view"), [(r) => r.name, (r) => r.exp_units, (r) => r.exp_avg, (r) => r.sold_units, (r) => r.sold_avg, (r) => r.over_sold, (r) => r.over_now, (r) => r.now], (r) => r.name);
    tb.replaceChildren(...rows.map((r) => reg(r, tr(r.id, [nameCell(r.name, r.id), U.num(r.exp_units), U.coin(r.exp_avg), U.num(r.sold_units), r.sold_avg == null ? "—" : U.coin(r.sold_avg),
      r.over_sold == null ? "—" : pctNode(r.over_sold), r.over_now == null ? "—" : pctNode(r.over_now), U.coin(r.now)], r.id))));
    if (rows.length) tb.append(totRow(GSUM.exp(rows)));
  });
  dash.draw("exp_note", (el) => {
    if (!ready(el, ["expired_view"])) return;
    el.textContent = rowsOf("expired_view").length ? ""
      : "Nothing to show yet. An item needs at least 3 expired units in the last 7 days.";
  });
  // ---------- Blizzard changes and their price effect (iteration 5.3) ----------
  const NEWS_TONE = { "As expected": "up", "Opposite": "down" };
  const newsRows = () => rowsOf("news_impact").map((r, k) => Object.assign({ key: r.id + "-" + k }, r));
  GSUM.news = (rows) => {
    const judged = rows.filter((r) => r.verdict === "As expected" || r.verdict === "Opposite" || (r.verdict === "No clear effect" && r.dir));
    const ok = judged.filter((r) => r.verdict === "As expected").length;
    return ["Total: " + U.num(rows.length) + " changes", "", "", "", "", "", "", "", "", judged.length ? ok + " of " + judged.length + " as expected" : "none judged yet"];
  };
  dash.draw("news_rows", (tb) => {
    if (!ready(tb, ["news_impact"])) return;
    const rows = tv("news", newsRows(), [(r) => r.name, (r) => r.kind, (r) => r.dir, (r) => r.t, (r) => r.before, (r) => r.now, (r) => r.chg, (r) => r.vs_mkt, (r) => r.qty_chg, (r) => r.verdict], (r) => r.name + " " + r.kind + " " + r.line);
    tb.replaceChildren(...rows.map((r) => {
      const ch = el$("span", "why", r.kind); ch.title = r.line + (r.title ? "\n\n" + r.title : "");
      const ex = r.dir > 0 ? tn("▲ up", "up") : r.dir < 0 ? tn("▼ down", "down") : el$("span", "muted", "unclear");
      const wh = el$("span", "", r.t ? (r.approx ? U.when(r.t).slice(0, 10) : U.when(r.t)) : "—"); if (r.approx) wh.title = "Date from the hotfix list; the exact time is not known";
      const res = tn(r.verdict, NEWS_TONE[r.verdict] || "");
      const parts = [["24 h", r.h24], ["3 days", r.h72], ["7 days", r.d7]].filter((x) => x[1] != null).map((x) => x[0] + " " + U.pct(x[1], true));
      res.title = parts.length ? "Against the market: " + parts.join(", ") : r.verdict === "Before tracking" ? "Posted before the first price snapshot (" + U.when(snapInfo().first) + ")" : "";
      return reg(r, tr(r.key, [nameCell(r.name, r.id), ch, ex, wh, r.before == null ? "—" : U.coin(r.before), r.now == null ? "not listed" : U.coin(r.now),
        r.chg == null ? "—" : pctNode(r.chg), r.vs_mkt == null ? "—" : pctNode(r.vs_mkt), r.qty_chg == null ? "—" : pctNode(r.qty_chg), res], r.id));
    }));
    if (rows.length) tb.append(totRow(GSUM.news(rows)));
  });
  dash.draw("news_note", (el) => {
    if (!ready(el, ["news_impact"])) return;
    el.textContent = rowsOf("news_impact").length ? "" : "No Blizzard change has named a tradeable item yet.";
  });
  dash.draw("chart_gap", (el) => {
    if (!ready(el, ["ladder_gap"])) return;
    if (waitSel()) return;
    const g = rowsOf("ladder_gap").find((r) => r.id === WOW.id);
    if (!g) return U.empty(el, "No price ladder history for this item yet.");
    const mk = (a) => g.t.map((t, k) => ({ t: t, v: a[k] })).filter((p) => p.v != null);
    if (mk(g.p1).length < 2) return U.empty(el, "Ladder history is saved about every 4 hours, so a line needs at least two saves. Saved so far: " + mk(g.p1).length + ".");
    U.lineChart(el, [{ label: "Cheapest price", color: U.pal[0], pts: mk(g.p1) }, { label: "Next price level", color: U.pal[1], pts: mk(g.p2) }], [],
      { yfmt: U.short, tipfmt: (v) => U.coin(v, { trim: false }), height: 220, aria: "Cheapest price and next price level over time" });
  });
  dash.draw("sell_note", (el) => {
    if (D("sellthru_view").status !== "ok") { el.textContent = ""; return; }
    el.textContent = D("sellthru_view").data.length ? ""
      : "No sales estimates yet.";
  });
  dash.draw("ch_sell", (el) => {
    if (!ready(el, ["sellthru_view"])) return;
    drillChart(el, "ch_sell", topRows("", rowsOf("sellthru_view"), 15), { flat: true, val: (r) => r.turnover, label: (r) => r.name, agg: "sum", cap: { top: 15, bottom: 0 }, fmt: U.short,
      tip: (r) => [el$("div", "", r.name), el$("div", "", U.num(r.sold_day, 1) + " sold per day at " + U.short(r.now))], aria: "Estimated gold turnover per day", empty: "No sales estimates for this selection yet." });
  });

  // ---------- margins ----------
  dash.draw("margin_rows", (tb) => {
    if (!ready(tb, ["recipe_margins"])) return;
    const rows = tv("mar", marRows(), MCOLS, (r) => r.name + " " + r.p + " " + r.cat);
    tb.replaceChildren(...rows.map((r) => { const nc = nameCell(r.name, r.out); delete nc.dataset.tip; const t = tr(r.id, [nc, r.p, r.cat, r.lvl == null ? "Trainer / unknown" : r.lvl, r.cost == null ? "no price for: " + r.missing : U.coin(r.cost), r.price == null ? "no listings" : U.coin(r.price),
      r.profit == null ? "—" : U.coin(r.profit, { signed: true, tone: true }), r.margin == null ? "—" : pctNode(r.margin), soldCell(r.sold_day, r.out)], r.out); t.dataset.recipe = r.id; return t; }));
  });
  dash.draw("margin_note", (el) => {
    const d = D("recipe_margins");
    if (d.status !== "ok") { el.textContent = ""; return; }
    el.textContent = !d.data.length ? "No recipe data yet."
      : marRows().length ? (WOW.mcan && !haveSkills() ? "No profession levels from the game yet." : "") : "No recipes match these filters.";
  });
  dash.draw("ch_margins", (el) => {
    if (!ready(el, ["recipe_margins"])) return;
    drillChart(el, "ch_margins", marRows().filter((r) => r.profit != null).map((r) => Object.assign({}, r, { id: r.out })), { val: (r) => r.profit, label: (r) => r.name, agg: "avg", cap: { top: 15, bottom: 0 }, fmt: signedShort, signed: true,
      tip: (r) => [el$("div", "", r.name + " (" + r.p + ")"), (() => { const d = el$("div", "", "Profit per craft: "); d.append(U.coin(r.profit, { signed: true, tone: true, trim: true })); return d; })()],
      aria: "Profit per craft in the current selection", empty: "No priced recipes match these filters." });
  });
  // ---------- margins: profession and category pickers ----------
  WOW.mp = ""; WOW.mc = ""; WOW.mprofit = false; WOW.mcan = false;
  const MCOLS = [(r) => r.name, (r) => r.p, (r) => r.cat, (r) => r.lvl, (r) => r.cost, (r) => r.price, (r) => r.profit, (r) => r.margin, (r) => r.sold_day];
  // ---------- my skills (read from the game) ----------
  const skillMap = () => { const m = new Map(); if (D("skills_saved").status === "ok") for (const r of D("skills_saved").data) { const l = Number(r.lvl); if (r.p && l > 0) m.set(r.p, l); } return m; };
  const canCraft = (r) => { const l = skillMap().get(r.p); return l != null && (r.lvl == null || r.lvl <= l); };
  const haveSkills = () => skillMap().size > 0;
  WOW.skillMsg = "";
  dash.draw("skills_msg", (el) => { el.textContent = WOW.skillMsg; });
  dash.draw("skills_panel", (el) => {
    if (!ready(el, ["recipe_margins"])) return;
    if (D("skills_saved").status === "loading") return;
    const profs = [...new Set(rowsOf("recipe_margins").map((r) => r.p))].sort(), cur = skillMap();
    if (!profs.length) { U.empty(el, "Recipe data is not loaded yet."); return; }
    // read-only: the levels come from the game (the addon reads each character's professions; the highest level counts)
    el.replaceChildren(...profs.map((p) => { const w = el$("div", "skill"); w.append(el$("span", "lbl", p), el$("b", "", cur.has(p) ? String(cur.get(p)) : "—")); return w; }));
  });
  function marRows() {
    let rows = rowsOf("recipe_margins").filter(listed("mar"));
    if (WOW.mp) rows = rows.filter((r) => r.p === WOW.mp);
    if (WOW.mc) rows = rows.filter((r) => r.cat === WOW.mc);
    if (WOW.mcan) rows = rows.filter(canCraft);
    if (WOW.mprofit) rows = rows.filter((r) => r.profit != null && r.profit > 0);
    if (!(TV.mar && TV.mar.col != null)) rows = rows.slice().sort((a, b) => (a.profit == null) - (b.profit == null) || (b.profit || 0) - (a.profit || 0));   // priced recipes first, most profitable on top
    return rows;
  }
  const mRedraw = () => ["margin_rows", "margin_note", "ch_margins", "msel_cat", "today_craft"].forEach((n) => dash.draw(n));
  const mp = document.querySelector("#m-prof"), mc = document.querySelector("#m-cat"), mpr = document.querySelector("#m-profit");
  if (mp) mp.addEventListener("change", () => { WOW.mp = mp.value; WOW.mc = ""; mRedraw(); });
  if (mc) mc.addEventListener("change", () => { WOW.mc = mc.value; mRedraw(); });
  const mcan = document.querySelector("#m-can");
  if (mcan) mcan.addEventListener("change", () => { WOW.mcan = mcan.checked; mRedraw(); dash.draw("today_craft"); });
  if (mpr) mpr.addEventListener("change", () => { WOW.mprofit = mpr.checked; mRedraw(); });
  const optsOf = (el, first, list, cur) => el.replaceChildren(...[["", first]].concat(list.map((x) => [x, x])).map(([v, t]) => { const o = el$("option", "", t); o.value = v; if (v === cur) o.selected = true; return o; }));
  dash.draw("msel_prof", (el) => {
    if (D("recipe_margins").status !== "ok") return;
    const set = new Set(D("recipe_margins").data.map((r) => r.p));
    optsOf(el, "All professions", [...set].sort(), WOW.mp);
  });
  dash.draw("msel_cat", (el) => {
    if (D("recipe_margins").status !== "ok") return;
    const set = new Set(D("recipe_margins").data.filter((r) => !WOW.mp || r.p === WOW.mp).map((r) => r.cat));
    optsOf(el, WOW.mp ? "All categories in " + WOW.mp : "All categories", [...set].sort(), WOW.mc);
  });

  // ---------- today ----------
  const todayRows = (tb, cols, rows, emptyText, mk) => {
    if (!rows.length) { const r = el$("tr"), td = el$("td", "muted", emptyText); td.colSpan = cols; r.append(td); tb.replaceChildren(r); return; }
    tb.replaceChildren(...rows.slice(0, 5).map(mk));
  };
  dash.draw("today_flip", (tb) => {
    if (!ready(tb, ["flip_view"])) return;
    const rows = rowsOf("flip_view").filter(flipOk).slice().sort((x, y) => (y.total == null ? -1 : y.total) - (x.total == null ? -1 : x.total) || y.profit - x.profit);
    todayRows(tb, 4, rows, "No flips right now.", (r) => tr(r.id, [nameCell(r.name, r.id), U.coin(r.min), U.coin(r.profit, { signed: true, tone: true }), pctNode(r.roi)], r.id));
  });
  dash.draw("today_floor", (tb) => {
    if (!ready(tb, ["scanner"])) return;
    const rows = rowsOf("scanner").filter((r) => r.vendor != null && r.min <= r.vendor).sort((x, y) => y.floor_profit - x.floor_profit);
    todayRows(tb, 3, rows, "Nothing at or below vendor value.", (r) => tr(r.id, [nameCell(r.name, r.id), U.coin(r.min), U.coin(r.floor_profit, { signed: true, tone: true })], r.id));
  });
  dash.draw("today_craft", (tb) => {
    if (!ready(tb, ["recipe_margins"])) return;
    const mine = haveSkills();
    let rows = rowsOf("recipe_margins").filter((r) => r.profit != null && r.profit > 0);
    if (mine) rows = rows.filter(canCraft);
    rows.sort((x, y) => y.profit - x.profit);
    todayRows(tb, 3, rows, mine ? "No profitable crafts at your levels." : "No profitable crafts. Your profession levels from the game will narrow this list once your game file is connected.", (r) => { const nc = nameCell(r.name, r.out); delete nc.dataset.tip; const t = tr(r.id, [nc, r.p, U.coin(r.profit, { signed: true, tone: true })], r.out); t.dataset.recipe = r.id; return t; });
  });
  dash.draw("today_sell", (tb) => {
    if (!ready(tb, ["advice"])) return;
    const rows = rowsOf("advice").filter((r) => /^consider selling/i.test(r.advice || ""));
    todayRows(tb, 4, rows, "Nothing you hold looks worth selling yet.", (r) => tr(r.id, [nameCell(r.item, r.id), r.avg == null ? "—" : U.coin(r.avg), r.price == null ? "no listings" : U.coin(r.price), r.dev7 == null ? "—" : pctNode(r.dev7)], r.id));
  });


  // ---------- global item search ----------
  const gs = document.querySelector("#g-search");
  if (gs) itemSearch(gs, (r) => { gs.value = ""; select(r.id, true); });

  // ---------- small stat grid helper ----------
  const statCell = (label, node, tone) => { const d = el$("div"), v = el$("b"); v.append(node instanceof Node ? node : document.createTextNode(node)); if (tone) v.dataset.tone = tone; d.append(el$("span", "lbl", label), v); return d; };
  const dayT = (s) => new Date(s + "T12:00:00").getTime();
  const fmtDate = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };

  // ---------- calculator: profit on a number of units, and what buying that many really costs (walks up the price ladder) ----------
  ["#pc-qty", "#pc-g", "#pc-s", "#pc-c"].forEach((s) => { const i = document.querySelector(s); if (i) i.addEventListener("input", () => dash.draw("calc_panel")); });
  dash.draw("calc_panel", (el) => {
    if (!ready(el, ["ladder_view", "latest", "trends", "ledger_pl"])) return;
    const id = selId(); if (id == null) return;
    const L = rowsOf("latest").find((r) => r.id === id), T = rowsOf("trends").find((r) => r.id === id) || {}, P = rowsOf("ledger_pl").find((r) => r.id === id);
    if (!L) { el.replaceChildren(el$("span", "muted", "This item has no current listings.")); return; }
    const lad = rowsOf("ladder_view").find((r) => r.id === id), lv = lad ? lad.lv : [];
    const qty = Math.max(1, Math.floor(+val("#pc-qty") || (P && P.qty > 0 ? P.qty : 20)));
    const typed = coins("#pc-g", "#pc-s", "#pc-c"), b = typed > 0 ? typed : L.min;
    const cost = qty * b, net = Math.round(L.min * 0.95) * qty, grid = el$("div", "mini"), kids = [el$("h3", "", U.num(qty) + " × " + L.name), grid];
    const profit = (price) => Math.round(price * 0.95) * qty - cost;
    const add = (label, node, tip) => { const d = statCell(label, node); if (tip) d.title = tip; grid.append(d); };
    add("Total cost", U.coin(cost), U.num(qty) + " × " + U.coinText(b));
    add("Break-even sell price each", U.coin(breakEven(b)));
    add("Received at today's lowest", U.coin(net), "After the 5% cut, at " + U.coinText(L.min) + " each");
    add("Profit at today's lowest", U.coin(net - cost, { signed: true, tone: true }));
    add("Return at today's lowest", pctNode(cost > 0 ? (net - cost) / cost : null));
    add("Profit at the normal price", T.avg7 ? U.coin(profit(T.avg7), { signed: true, tone: true }) : "needs more data");
    add("Sell price for a 10% profit", U.coin(Math.ceil((b * 1.1) / 0.95)));
    const ahead = lv.length ? lv[0][1] : 0;
    add("Days to sell them all", T.sold_day > 0 ? ((ahead + qty) / T.sold_day < 0.1 ? "under 0.1" : U.num((ahead + qty) / T.sold_day, 1)) : "unknown yet", T.sold_day > 0 ? "Estimate: the market sells about " + U.num(T.sold_day, 1) + " a day, and the " + U.num(ahead) + " units already at the lowest price sell before yours" : "");
    if (lv.length) {
      let need = qty, sum = 0; const depth = lv.reduce((a, x) => a + x[1], 0);
      for (const [p, q] of lv) { const take = Math.min(need, q); sum += take * p; need -= take; if (!need) break; }
      const tip = "Buying walks up the listings from the cheapest";
      if (need) add("Buying them on the AH now", "only " + U.num(depth) + " in the cheapest levels", tip);
      else { add("Buying them on the AH now", U.coin(sum), tip); add("Average price each", U.coin(Math.round(sum / qty)), tip); add("Premium over the lowest", pctNode(sum / qty / lv[0][0] - 1), tip); }
      const table = el$("table", "tbl"), hd = el$("tr"), th = el$("thead"), bd = el$("tbody"); let cum = 0;
      ["Price each", "Units", "Units up to here", "vs lowest"].forEach((t) => hd.append(el$("th", "", t)));
      th.append(hd); lv.forEach(([p, q]) => { cum += q; bd.append(tr(null, [U.coin(p), U.num(q), U.num(cum), pctNode(p / lv[0][0] - 1)])); });
      table.append(th, bd); const sc = el$("div", "scroll"); sc.append(table); kids.push(sc);
    }
    el.replaceChildren(...kids);
  });

  // ---------- profit history ----------
  // Profit over time: each day adds what you received from sales and subtracts what you paid for purchases
  // realized over time (user 2026-12-14): each sale counts on its day as received − its units at the item's avg cost (collected = free);
  // the cost of units used up outside sales has no date, so it lands on the last point (now), which always equals the Realized tile
  function salesSeries() {
    const byDay = new Map(), P = new Map(rowsOf("ledger_pl").map((r) => [r.id, r])); let any = false, soldCost = 0;
    const unitCost = (p) => { const acq = (p.bought || 0) + (p.collected || 0); return acq ? p.paid / acq : 0; };
    for (const r of rowsOf("ledger_all")) {
      if (r.how !== "sold" && r.how !== "vendored" && r.how !== "buyback") continue;
      const p = P.get(r.id), c = p ? r.qty * unitCost(p) : 0, sgn = r.how === "buyback" ? -1 : 1;
      byDay.set(r.date, (byDay.get(r.date) || 0) + sgn * (r.qty * Number(r.unit || 0) - c)); soldCost += sgn * c; any = true;
    }
    // deposits lost on expired/cancelled listings count on the day the listing came back (user 2026-12-08)
    for (const d of rowsOf("deposits_saved")) if (d.kind === "lost" && d.dep > 0) { byDay.set(d.date, (byDay.get(d.date) || 0) - d.dep); any = true; }
    if (!any) return [];
    const days = [...byDay].sort((x, y) => (x[0] < y[0] ? -1 : 1));
    let cum = 0; const pts = [{ t: dayT(days[0][0]) - 86400e3, v: 0 }];
    for (const [d, p] of days) { cum += p; pts.push({ t: dayT(d), v: Math.round(cum) }); }
    const total = P.size ? [...P.values()].reduce((a, r) => a + (r.real || 0), 0) : cum;   // includes the cost of units used up
    pts.push({ t: Math.max(Date.now(), pts[pts.length - 1].t + 1), v: Math.round(total) });   // the line runs to now
    return pts;
  }
  dash.draw("ch_profit", (el) => {
    if (!ready(el, ["ledger_all", "ledger_pl", "deposits_saved"])) return;
    const pts = salesSeries();
    if (!pts.length) return U.empty(el, "No purchases or sales yet.");
    U.lineChart(el, [{ label: "Realized", color: U.pal[2 % U.pal.length], pts: pts }], [], { yfmt: signedShort, tipfmt: (v) => U.coin(v, { signed: true, tone: true, trim: false }), aria: "Realized profit over time: sales after the cut minus the avg cost of the units sold and deposits lost; the last point adds the cost of units used up" });
  });
  dash.draw("ch_realized", (el) => {
    if (!ready(el, ["ledger_pl"])) return;
    const rows = rowsOf("ledger_pl").filter((r) => (r.sold > 0 || r.paid > 0 || r.dep > 0) && Math.round(r.real || 0) !== 0).sort((x, y) => y.real - x.real);
    U.hbar(el, rows.map((r) => ({ id: r.id, label: r.item, v: r.real, tip: [el$("div", "", r.item), (() => { const d = el$("div", "", "Realized: "); d.append(U.coin(r.real, { signed: true, tone: true, trim: false })); return d; })()] })),
      { onPick: (r) => select(r.id, true), fmt: signedShort, signed: true, aria: "Realized gain or loss per item", empty: "Realized profit per item shows here once you sell or use up something you bought." });
  });

  // ---------- levelling planner ----------
  WOW.lvp = "";
  const lvSel = document.querySelector("#lv-prof");
  if (lvSel) lvSel.addEventListener("change", () => { WOW.lvp = lvSel.value; ["lv_rows", "lv_note"].forEach((n) => dash.draw(n)); });
  const lvProf = () => { const m = skillMap(); return m.has(WOW.lvp) ? WOW.lvp : [...m.keys()].sort()[0] || ""; };
  dash.draw("lv_sel", (el) => {
    const m = skillMap(), list = [...m.keys()].sort(), cur = lvProf();
    if (!list.length) { el.replaceChildren(el$("option", "", "No profession levels from the game yet")); return; }
    el.replaceChildren(...list.map((p) => { const o = el$("option", "", p + " (level " + m.get(p) + ")"); o.value = p; if (p === cur) o.selected = true; return o; }));
  });
  const lvRows = () => {
    const p = lvProf(), L = skillMap().get(p);
    if (!p) return [];
    return rowsOf("recipe_margins").filter((r) => r.p === p && r.lvl != null && r.lvl <= L && r.lvl >= L - 30 && r.cost != null && r.price != null && r.n >= WOW.minlist)
      .map((r) => Object.assign({ net: r.cost - Math.round(r.price * 0.95) }, r)).sort((x, y) => x.net - y.net).slice(0, 10);
  };
  dash.draw("lv_note", (el) => {
    if (D("recipe_margins").status !== "ok") { el.textContent = ""; return; }
    el.textContent = !lvProf() ? "No profession levels from the game yet. Connect your game file at the top of the page." : lvRows().length ? "" : "No priced recipes with a known required level in your range. Recipes taught by trainers are not included.";
  });
  dash.draw("lv_rows", (tb) => {
    if (!ready(tb, ["recipe_margins"])) return;
    tb.replaceChildren(...lvRows().map((r) => { const nc = nameCell(r.name, r.out); delete nc.dataset.tip; const t = tr(r.id, [nc, r.lvl, U.coin(r.cost), U.coin(Math.round(r.price * 0.95)), U.coin(-r.net, { signed: true, tone: true }), soldCell(r.sold_day, r.out)], r.out); t.dataset.recipe = r.id; return t; }));
  });

  // ---------- gold ----------
  const goldRows = () => (D("gold_saved").status === "ok" ? D("gold_saved").data : []).map((r) => ({ id: r.id, date: r.date, amount: Number(r.amount) })).filter((r) => r.date && isFinite(r.amount)).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  const goalRow = () => { const g = D("goal_saved").status === "ok" ? D("goal_saved").data[0] : null; return g && Number(g.target) > 0 ? { id: g.id, target: Number(g.target), by: g.by || "" } : null; };
  const setBig = (el, node) => { el.classList.remove("dash-skeleton"); el.replaceChildren(node instanceof Node ? node : document.createTextNode(node)); };
  dash.draw("goal_now", (el) => {
    if (!ready(el, ["goal_saved"])) return;
    const t = goalRow();
    if (!t) { U.empty(el, "No goal saved yet. Tell Claude your goal."); return; }
    const box = el$("div", "mini"); box.append(statCell("Goal", U.coin(t.target, { trim: true })), statCell("By", t.by || "no date"));
    el.replaceChildren(box);
  });
  dash.draw("g_now", (el) => { if (!ready(el, ["gold_saved"])) return; const g = goldRows(); setBig(el, g.length ? U.coin(g[g.length - 1].amount, { trim: true }) : "Not read yet"); });
  dash.draw("g_net", (el) => {
    if (!ready(el, ["gold_saved", "portfolio"])) return;
    const g = goldRows(), P = rowsOf("portfolio")[0];
    setBig(el, g.length && P ? U.coin(g[g.length - 1].amount + (P.value || 0), { trim: true }) : "—");
  });
  dash.draw("g_goal", (el) => {
    if (!ready(el, ["gold_saved", "goal_saved"])) return;
    const g = goldRows(), t = goalRow();
    setBig(el, !t ? "No goal set" : !g.length ? "Not read yet" : U.pct(g[g.length - 1].amount / t.target));
  });
  // how much gold a day it takes to reach the goal by its date
  dash.draw("g_pace", (el) => {
    if (!ready(el, ["gold_saved", "goal_saved"])) return;
    const g = goldRows(), t = goalRow();
    if (!t || !g.length || !t.by) { el.textContent = "—"; return; }
    const left = t.target - g[g.length - 1].amount, days = Math.ceil((new Date(t.by + "T00:00:00") - Date.now()) / 864e5);
    if (left <= 0) { el.textContent = "reached"; el.dataset.tone = "up"; return; }
    if (days <= 0) { el.textContent = "date passed"; el.dataset.tone = "down"; return; }
    el.replaceChildren(U.coin(Math.ceil(left / days), { trim: true }), "/day · " + days + " days left");
    el.parentElement.title = "To reach " + U.coinText(t.target) + " by " + t.by + ": " + U.coinText(left) + " more over " + days + " days";
  });
  dash.draw("gold_rows", (tb) => {
    if (!ready(tb, ["gold_saved", "gold_days"])) return;
    const g = goldRows(), by = new Map(rowsOf("gold_days").map((r) => [r.date, r]));
    if (!g.length) { const r = el$("tr"), td = el$("td", "muted", "No entries yet."); td.colSpan = 5; r.append(td); tb.replaceChildren(r); return; }
    const coin = (v) => (v ? U.coin(v, { signed: true, tone: true }) : "—"), sum = { change: 0, trades: 0, other: 0 };
    tb.replaceChildren(...g.map((r, i) => {
      const d = by.get(r.date) || { trades: 0, other: 0, seen: 0 }, change = i ? r.amount - g[i - 1].amount : 0, other = i ? change - d.trades : 0;
      sum.change += change; sum.trades += i ? d.trades : 0; sum.other += other;
      const o = el$("span"); o.append(coin(other)); if (i && d.seen) o.title = "Includes " + U.coinText(d.seen) + " on characters seen for the first time";
      return tr(r.id, [r.date, U.coin(r.amount), coin(change), i ? coin(d.trades) : "—", o]);
    }).reverse());
    tb.append(totRow(["Total", U.coin(g[g.length - 1].amount), coin(sum.change), coin(sum.trades), coin(sum.other)]));
  });

  // ---------- info ----------
  dash.draw("ch_runs", (el) => { if (!ready(el, ["runs_view"])) return; U.timeline(el, rowsOf("runs_view")); });
  const resultLabel = { new_snapshot: "New prices saved", no_change: "Ran, prices unchanged", failed: "Failed", legacy: "Earlier snapshot" };
  dash.draw("run_rows", (tb) => {
    if (!ready(tb, ["runs_view"])) return;
    tb.replaceChildren(...rowsOf("runs_view").map((r) => tr(r.key, [U.when(r.t), tn(resultLabel[r.result] || r.result, r.result === "new_snapshot" ? "up" : r.result === "failed" ? "down" : ""), r.snap_t ? U.when(r.snap_t) : "—",
      r.items == null ? "—" : U.num(r.items), r.listings == null ? "—" : U.num(r.listings), r.seconds == null ? "—" : String(r.seconds), r.note || ""])));
  });
  // ---------- BiS: the guide's picks per class/spec (site/data/bis/*.json) with Blizzard's item data, your holdings and today's AH price ----------
  // Only the specs that have a data file can be picked; add a file to site/data/bis/ to enable another one.
  const BIS_SPECS = [["Warrior", ["Arms", "Fury", "Protection"]], ["Paladin", ["Holy", "Protection", "Retribution"]], ["Hunter", ["Beast Mastery", "Marksmanship", "Survival"]],
    ["Rogue", ["Assassination", "Combat", "Subtlety"]], ["Priest", ["Discipline", "Holy", "Shadow"]], ["Shaman", ["Elemental", "Enhancement", "Restoration"]],
    ["Mage", ["Arcane", "Fire", "Frost"]], ["Warlock", ["Affliction", "Demonology", "Destruction"]], ["Druid", ["Balance", "Feral", "Restoration"]]];
  WOW.side = "horde";       // your faction: items and sources for the other faction are left out
  WOW.bisSpec = "warrior-fury";
  // content phases: each spec has one file per phase (site/data/bis/<class>-<spec>/<phase>.json); phases without a file are placeholders
  const BIS_PHASES = [["pre-raid", "Pre-raid BiS"], ["phase-1", "Phase 1"], ["phase-2", "Phase 2"], ["phase-3", "Phase 3"], ["phase-4", "Phase 4"], ["phase-5", "Phase 5"], ["phase-6", "Phase 6"]];
  WOW.bisPhase = null;   // null = the newest phase that has a list for the picked spec
  const bisPhases = () => {
    const have = new Map();
    for (const r of rowsOf("bis")) if (r.spec === WOW.bisSpec && !have.has(r.phase)) have.set(r.phase, r.phase_name || r.phase);
    const list = BIS_PHASES.map(([k, l]) => ({ key: k, label: have.get(k) || l, has: have.has(k) }));
    for (const [k, l] of have) if (!BIS_PHASES.some((p) => p[0] === k)) list.push({ key: k, label: l, has: true });
    return list;
  };
  const curPhase = () => { const ph = bisPhases(), on = ph.filter((p) => p.has); if (WOW.bisPhase && on.some((p) => p.key === WOW.bisPhase)) return WOW.bisPhase; return on.length ? on[on.length - 1].key : null; };
  const specKey = (c, s) => (c + "-" + s).toLowerCase().replace(/[^a-z]+/g, "-");
  const WHB = "https://www.wowhead.com/forever/";
  const bisAll = () => rowsOf("bis");
  WOW.bisInfo = (id) => bisAll().find((r) => r.id === id) || null;
  const bisOwned = () => {
    const d = D("holdings_saved"), m = new Set();
    if (d.status !== "ok") return m;
    for (const c of d.data) { const items = typeof c.items === "string" ? JSON.parse(c.items) : c.items || {}; for (const [k, v] of Object.entries(items)) if ((v || []).some(Boolean)) m.add(Number(k)); }
    return m;
  };
  const bisPrice = (r, L) => (r.bind === "Binds when picked up" || r.bind === "Binds to Account" ? null : L.has(r.id) ? L.get(r.id) : null);
  // one spec's rows, other faction left out, ranked again 1, 2, 3 … within each slot
  function bisRows() {
    const L = new Map(rowsOf("latest").map((r) => [r.id, r.min])), own = bisOwned();
    const ph = curPhase();
    const rows = bisAll().filter((r) => r.spec === WOW.bisSpec && r.phase === ph && (!r.side || r.side === WOW.side)).slice()
      .sort((a, b) => a.so - b.so || a.rank - b.rank);
    let slot = null, n = 0, prev = null;
    return rows.map((r) => {
      if (r.slot !== slot) { slot = r.slot; n = 0; prev = null; }
      if (r.rank !== prev) { n++; prev = r.rank; }
      return Object.assign({}, r, { r: n, owned: own.has(r.id), price: bisPrice(r, L), craft: craftCost(r, L) });
    });
  }
  const SRC_LABEL = { drop: "Drop", quest: "Quest", crafted: "Crafted", reputation: "Reputation", vendor: "Vendor", ah: "AH" };
  const whLink = (path, text) => { const a = el$("a", "whl", text); a.href = WHB + path; a.target = "_blank"; a.rel = "noopener noreferrer"; return a; };
  function bisItem(r) {
    const w = el$("span", "namecell");
    if (r.icon) { const im = el$("img", "ico"); im.src = r.icon; im.alt = ""; im.width = 18; im.height = 18; w.append(im, " "); }
    else { const ic = iconImg(r.id); if (ic) w.append(ic, " "); }
    const a = whLink("item=" + r.id, r.name || "Item " + r.id);
    if (r.q != null) a.classList.add("nm", "q" + r.q);
    w.append(a);
    w.title = r.icls ? r.icls + (r.isub ? " – " + r.isub : "") : catText(r.id);
    return w;
  }
  function bisWhere(r) {
    const w = el$("span", "bwhere");
    const parts = (typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail || []).filter((p) => !p.side || p.side === WOW.side);
    parts.forEach((p, i) => {
      if (i) w.append(" – ");
      if (p.giver) w.append("from ");
      if (p.npc) w.append(whLink("npc=" + p.npc, p.name || "NPC " + p.npc));
      else if (p.item) w.append(whLink("item=" + p.item, p.name || "Item " + p.item));
      else if (p.quest) w.append(whLink("quest=" + p.quest, p.name || "Quest " + p.quest));
      else if (p.zone) w.append(whLink("zone=" + p.zone, p.name || "Zone " + p.zone));
      else w.append(p.text || "");
    });
    const needs = (typeof r.needs === "string" ? JSON.parse(r.needs || "[]") : r.needs || []).filter((n) => !n.side || n.side === WOW.side);
    if (needs.length) {
      const n = el$("span", "bneeds", "needs " + needs.map((x) => (x.pvp ? "PvP " + x.pvp : x.standing + " with " + x.faction)).join(", "));
      n.title = "Required to buy or use this item";
      w.append(" · ", n);
    }
    return w;
  }
  // Cost: AH price, crafting cost from Blizzard's recipe and today's reagent prices, vendor gold price, and any currency (e.g. Tarnished Undermine Reals from Pix Xizzix)
  const bisCost = (r) => (typeof r.cost === "string" ? JSON.parse(r.cost || "[]") : r.cost || []);
  const curShort = (name) => (/undermine real/i.test(name || "") ? "Reals" : name || "currency");
  const RECIPE_OF = { src: null, map: null };
  function recipeOf(id) {
    const d = D("recipes"); if (d.status !== "ok") return null;
    if (RECIPE_OF.src !== d.data) { RECIPE_OF.src = d.data; RECIPE_OF.map = new Map(); for (const x of d.data) if (!RECIPE_OF.map.has(x.out)) RECIPE_OF.map.set(x.out, x); }
    return RECIPE_OF.map.get(id) || null;
  }
  // {total, missing, lines}: reagents at today's lowest prices; missing = reagents with no listing
  function craftCost(r, L) {
    if (r.source !== "crafted") return null;
    const rec = recipeOf(r.id); if (!rec) return null;
    const N = D("names").status === "ok" ? new Map(rowsOf("names").map((x) => [x.id, x.name])) : new Map();
    const reag = typeof rec.r === "string" ? JSON.parse(rec.r) : rec.r || [];
    let total = 0, missing = 0; const lines = [];
    for (const [id, qty] of reag) {
      const p = L.get(id), nm = N.get(id) || "Item " + id;
      if (p == null) { missing++; lines.push(qty + " × " + nm + ": no listing"); }
      else { total += p * qty; lines.push(qty + " × " + nm + " @ " + U.coinText(p) + " = " + U.coinText(p * qty)); }
    }
    const per = rec.q > 1 ? rec.q : 1;
    return { total: Math.round(total / per), missing: missing, lines: lines, prof: rec.p };
  }
  // the cheapest complete gold price for the total: AH, crafting (all reagents listed) or the vendor's gold price
  function bisGold(r) {
    const opts = [];
    if (r.price != null) opts.push(r.price);
    if (r.craft && !r.craft.missing) opts.push(r.craft.total);
    for (const c of bisCost(r)) if (c.copper != null) opts.push(c.copper);
    return opts.length ? Math.min(...opts) : null;
  }
  function bisPriceCell(r) {
    const w = el$("span", "bcost"), add = (lbl, node) => { if (w.childNodes.length) w.append(" · "); if (lbl) w.append(el$("span", "blbl", lbl + " ")); w.append(node); };
    if (r.price != null) add(r.craft ? "AH" : "", U.coin(r.price));
    if (r.craft) {
      const c = el$("span", "bcraft"), ce = U.coin(r.craft.total); c.append(ce); if (r.craft.missing) c.append(" +?");
      ce.title = c.title = r.craft.prof + " reagents at today's lowest prices:\n" + r.craft.lines.join("\n") + "\nTotal: " + U.coinText(r.craft.total) + (r.craft.missing ? " (" + r.craft.missing + " reagent" + (r.craft.missing > 1 ? "s" : "") + " not listed)" : "");
      add("Craft", c);
    }
    for (const c of bisCost(r)) {
      if (c.copper != null) { add("", U.coin(c.copper)); continue; }
      const a = whLink("currency=" + c.currency, c.amount + " " + curShort(c.name));
      a.title = c.name + ": looted from dungeon bosses (level 52+, once per boss per day). Not sold on the AH, so it has no gold price.";
      add("", a);
    }
    if (!w.childNodes.length) w.append("–");
    return w;
  }
  function bisRow(r, slotText) {
    const rk = el$("span", "", String(r.r)); if (r.tier) rk.title = r.tier;
    const own = r.owned ? tn("✔", "up") : "";
    const row = tr(r.spec + ":" + r.slot + ":" + r.id, [slotText, rk, bisItem(r), SRC_LABEL[r.source] || r.source || "—", bisWhere(r), own, bisPriceCell(r)]);
    if (r.owned) row.classList.add("owned");
    return row;
  }
  dash.draw("bis_spec", (sel) => {
    const have = new Set(bisAll().map((r) => r.spec));
    if (sel.dataset.built === String(have.size)) return;
    sel.dataset.built = String(have.size);
    sel.replaceChildren(...BIS_SPECS.flatMap(([c, specs]) => specs.map((s) => {
      const o = el$("option", "", c + " – " + s); o.value = specKey(c, s); o.disabled = !have.has(o.value); o.selected = o.value === WOW.bisSpec; return o;
    })));
  });
  dash.draw("bis_phase", (sel) => {
    const ph = bisPhases(), cur = curPhase(), sig = WOW.bisSpec + ":" + ph.map((p) => p.key + (p.has ? 1 : 0)).join(",") + ":" + cur;
    if (sel.dataset.built === sig) return;
    sel.dataset.built = sig;
    sel.replaceChildren(...ph.map((p) => { const o = el$("option", "", p.has ? p.label : p.label + " – no list yet"); o.value = p.key; o.disabled = !p.has; o.selected = p.key === cur; return o; }));
  });
  const bisPh = document.getElementById("bisphase");
  if (bisPh) bisPh.addEventListener("change", () => { WOW.bisPhase = bisPh.value; ["bis_next", "bis_all", "bis_src", "bis_prog", "bis_phase"].forEach((n) => dash.draw(n)); });
  const bisSel = document.getElementById("bisspec");
  if (bisSel) bisSel.addEventListener("change", () => { WOW.bisSpec = bisSel.value; ["bis_next", "bis_all", "bis_src", "bis_prog", "bis_phase"].forEach((n) => dash.draw(n)); });
  // share of the BiS pieces you own: per slot its top-ranked item (top two for rings and trinkets)
  dash.draw("bis_prog", (el) => {
    if (D("bis").status !== "ok") { el.replaceChildren(); return; }
    const by = new Map();
    for (const r of bisRows()) { if (!by.has(r.slot)) by.set(r.slot, []); by.get(r.slot).push(r); }
    let have = 0, all = 0; const miss = [];
    for (const [slot, items] of by) for (const r of items.slice(0, items[0].count || 1)) { all++; if (r.owned) have++; else miss.push(slot + ": " + (r.name || "Item " + r.id)); }
    const pct = all ? Math.round((have / all) * 100) : 0;
    const bar = el$("div", "bpbar"), fill = el$("div", "bpfill"); fill.style.width = pct + "%"; bar.append(fill);
    bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100"); bar.setAttribute("aria-valuenow", String(pct));
    el.title = "BiS pieces owned: the top item of each slot (top two for rings and trinkets)" + (miss.length ? "\nMissing:\n" + miss.join("\n") : "");
    el.replaceChildren(el$("span", "lbl", "BiS owned"), bar, el$("span", "bppct", pct + "% · " + have + " / " + all));
  });
  dash.draw("bis_src", (el) => {
    const ph = curPhase(), r = bisAll().find((x) => x.spec === WOW.bisSpec && x.phase === ph);
    el.replaceChildren();
    if (r && r.guide) { const a = el$("a", "", "Guide ↗"); a.href = r.guide; a.target = "_blank"; a.rel = "noopener noreferrer"; el.append(a); }
  });
  const bisEmpty = (tb, text) => { const r = el$("tr"), td = el$("td", "muted", text); td.colSpan = 7; r.append(td); tb.replaceChildren(r); };
  dash.draw("bis_all", (tb) => {
    if (!ready(tb, ["bis", "latest"])) return;
    const rows = bisRows();
    if (!rows.length) return bisEmpty(tb, "No items for this spec.");
    let last = null;
    tb.replaceChildren(...rows.map((r) => { const first = r.slot !== last; last = r.slot; const t = bisRow(r, first ? r.slot : ""); if (first) t.classList.add("bisgrp"); return t; }));
  });
  // per slot: its top items (one, or two for rings and trinkets); the ones you own show as done
  dash.draw("bis_next", (tb) => {
    if (!ready(tb, ["bis", "latest"])) return;
    const rows = bisRows(), slots = [];
    for (const r of rows) { let s = slots.find((x) => x.slot === r.slot); if (!s) slots.push((s = { slot: r.slot, count: r.count || 1, items: [] })); s.items.push(r); }
    if (!slots.length) return bisEmpty(tb, "No items for this spec.");
    let total = 0, n = 0;
    const cur = new Map();   // currency id -> {name, amount} summed over the missing items
    // a slot holds `count` items (two rings, two trinkets): one row for each of its top `count` items, owned ones shown as done
    const out = slots.flatMap((s) => s.items.slice(0, s.count).map((pick, k) => {
      if (!pick.owned) {
        const g = bisGold(pick);
        if (g != null) { total += g; n++; }
        for (const c of bisCost(pick)) { if (c.currency == null) continue; const x = cur.get(c.currency) || { name: c.name, amount: 0 }; x.amount += c.amount; cur.set(c.currency, x); }
      }
      return bisRow(pick, k ? "" : s.slot);
    }));
    const tc = el$("span", "bcost"); tc.append(U.coin(total));
    for (const [id, c] of cur) { tc.append(" + "); const a = whLink("currency=" + id, c.amount + " " + curShort(c.name)); a.title = c.name + " needed for the missing vendor items"; tc.append(a); }
    const tot = totRow(["Total", "", n + " priced in gold", "", "", "", tc]);
    tot.title = "For each missing item the cheapest gold price: AH, crafting (only when every reagent is listed) or the vendor; plus the currency the missing vendor items cost";
    tb.replaceChildren(...out, tot);
  });
})();
