// Runs the website's own code (luaparse.js, runtime.js, calcs.js) in Node, without a browser, so the tests check exactly what is published.
//   const page = await open({ db: {...}, sets: { names: [...] } });   db = the addon's saved table; sets = public data (data/*.json), empty when left out
//   page.rows("ledger_saved")                                        any dataset or calculation, as the page sees it
const fs = require("fs"), path = require("path"), vm = require("vm");
const SITE = process.env.SITE_DIR || path.join(__dirname, "..", "..", "site");   // SITE_DIR: test another version of the code
const scripts = ["luaparse.js", "runtime.js", "calcs.js"].map((f) => new vm.Script(fs.readFileSync(path.join(SITE, f), "utf8"), { filename: f }));

// a JS value as a Lua table, the way WoW writes SavedVariables
function lua(v) {
  if (v == null) return "nil";
  if (Array.isArray(v)) return "{\n" + v.map((x) => lua(x) + ",\n").join("") + "}";
  if (typeof v === "object") return "{\n" + Object.entries(v).filter(([, x]) => x != null).map(([k, x]) => "[" + (/^-?\d+$/.test(k) ? k : JSON.stringify(k)) + "] = " + lua(x) + ",\n").join("") + "}";
  return typeof v === "string" ? JSON.stringify(v) : String(v);
}

async function open({ db, text, sets = {}, now } = {}) {
  const inputs = [], errors = [];
  const node = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, on: {}, addEventListener(k, f) { this.on[k] = f; }, append() {}, replaceChildren() {}, setAttribute() {}, querySelectorAll: () => [] });
  const document = Object.assign(node(), { hidden: false, readyState: "complete", visibilityState: "visible", body: node(), getElementById: () => null, querySelectorAll: () => [], createElement: (t) => { const n = node(); if (t === "input") inputs.push(n); return n; } });
  const RealDate = Date, at = now ? now * 1000 : null;
  const FakeDate = at ? class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(at); } static now() { return at; } } : RealDate;
  const ctx = vm.createContext({
    document, console: Object.assign({}, console, { error: (...a) => errors.push(a.map((x) => (x && x.stack) || String(x)).join(" ")) }), Date: FakeDate, history: { replaceState() {} }, AbortController,
    setInterval: () => 0, setTimeout, clearTimeout, requestAnimationFrame: () => 0, addEventListener() {}, indexedDB: { open() { throw new Error("no browser storage in tests"); } },
    fetch: async (url) => { const id = url.replace(/^data\//, "").replace(/\.json.*$/, ""); return { ok: true, json: async () => sets[id] || [] }; },
  });
  ctx.window = ctx;
  scripts.forEach((s) => s.runInContext(ctx));
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 50 && ctx.dash.data("names").status === "loading"; i++) await new Promise((r) => setTimeout(r, 2));
  if (db || text) {
    const src = text || "\nWoWForeverCompanionDB = " + lua(db) + "\n";
    await inputs[0].on.change.call(Object.assign(inputs[0], { files: [{ name: "WoWForeverCompanion.lua", lastModified: at || Date.now(), text: async () => src }] }));
    if (ctx.dash.data("gamedb").data.length !== 1) throw new Error("the page could not read the game file: " + errors.join("\n"));
  }
  return {
    errors,
    rows: (id) => { const d = ctx.dash.data(id); if (d.status !== "ok") throw new Error(id + ": " + d.status + " " + ((d.error && d.error.stack) || "")); return JSON.parse(JSON.stringify(d.data)); },
  };
}
module.exports = { open, lua, SITE };
