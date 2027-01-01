// Made-up characters, items and trades for the tests. Never put anything from a real game file here: this repository is public.
const NOW = Math.floor(Date.parse("2027-01-20T12:00:00Z") / 1000), H = 3600, DAY = 86400;
const ME = "Testa Tester-PvP", BANK = "Testa Bank-PvP", FUND = "Fonda Fund-PvP";
const ITEMS = { 1001: "Test Ore", 1002: "Test Bar", 1003: "Test Boots", 1004: "Test Herb" };
const PRICE = { 1001: 1000, 1002: 5000, 1003: 20000, 1004: 300 };

const names = Object.entries(ITEMS).map(([id, name]) => ({ id: +id, name, vendor: 50, icon: null, q: 1 }));
const T = [10, 8, 6, 4, 3, 2, 1, 0].map((d) => (NOW - d * DAY - H) * 1000);
const sets = (over = {}) => Object.assign({
  names, snaps: T.map((t) => ({ t })),
  cats: names.map((r) => ({ id: r.id, cls: "Trade Goods", sub: "Test", bind: null })),
  history: names.map((r) => ({ id: r.id, m: T.map(() => PRICE[r.id]), d: T.map(() => PRICE[r.id]), q: T.map(() => 50), n: T.map(() => 12), o: T.map(() => 5), x: T.map(() => 1) })),
}, over);

// one character as the addon saves it
const char = (o = {}) => Object.assign({ class: 1, money: 0, items: { bags: {}, bank: {}, mail: {}, auctions: {}, equipped: {} }, auctionList: [], at: { money: NOW, bags: NOW, mail: NOW, auctions: NOW } }, o);
const world = (o = {}) => Object.assign({ v: 3, chars: { [ME]: char(), [BANK]: char() }, events: [], moneyLog: {}, warband: { items: {} } }, o);
const fund = { name: "Test Fund", char: FUND, start: "2027-01-01", fee: 0.2, investors: [{ name: "Investor A", gold: 100000, date: "2027-01-01" }] };

const sell = (id, qty, unit, t, o = {}) => { const total = qty * unit, cut = Math.floor(total * 0.05), deposit = o.deposit || 0; return Object.assign({ kind: "sell", char: ME, t, id, name: ITEMS[id], qty, total, cut, deposit, net: total - cut + deposit }, o); };
const buy = (id, qty, unit, t, o = {}) => Object.assign({ kind: "buy", char: ME, t, id, name: ITEMS[id], qty, total: qty * unit }, o);
const post = (id, qty, unit, t, o = {}) => Object.assign({ kind: "post", char: ME, t, id, qty, unit, total: qty * unit, hours: 3, deposit: 0 }, o);
const back = (kind, id, qty, t, o = {}) => Object.assign({ kind, char: ME, t, id, name: ITEMS[id], qty, total: 0 }, o);
const vendor = (id, qty, unit, t, o = {}) => Object.assign({ kind: "vendor", char: ME, t, id, qty, unit, total: qty * unit }, o);
const date = (t) => { const d = new Date(t * 1000); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
module.exports = { NOW, H, DAY, ME, BANK, FUND, ITEMS, PRICE, sets, char, world, fund, sell, buy, post, back, vendor, date };
