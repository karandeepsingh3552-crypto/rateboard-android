/* Answers the screen's requests on the phone itself (the desktop version asked the computer).
   Products and settings are saved on this phone; the background checker is told when they change. */
(function (root) {
'use strict';
const A = root.Android;
const now = () => Date.now() / 1000;
const get = (k, d) => { try { const v = A.get(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
const put = (k, v) => A.set(k, JSON.stringify(v));
const tell = c => A.command(JSON.stringify(c));
const SITES = RB.SITES;
const tidy = s => { s = String(s || '').split(/\s+/).join(' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : ''; };
const money = v => { const s = String(v ?? '').replace(/[,₹\s]/g, ''); return s && s !== 'None' && !isNaN(+s) ? +s : null; };

function settings() { return Object.assign({}, RB.DEFAULTS, get('settings', {})); }
function products() { return get('products', []); }

function saveProduct(p) {
  const list = products();
  const links = {};
  SITES.forEach(s => { const u = String((p.links || {})[s] || '').trim(); if (/^https?:\/\//.test(u)) links[s] = u; });
  const [gc, gb] = RB.guessGroup(p.model);
  const item = {
    model: String(p.model).trim(), priority: p.priority === 'hot' ? 'hot' : 'normal',
    target: money(p.target), links, active: p.active !== false,
    category: tidy(p.category) || gc, brand: tidy(p.brand) || gb,
    sale_price: money(p.sale_price), commission: money(p.commission),
  };
  item.hot = item.priority === 'hot';
  let id = p.id ? +p.id : null;
  const i = id ? list.findIndex(x => x.id === id) : -1;
  if (i >= 0) list[i] = Object.assign({}, list[i], item, {id});
  else { id = list.reduce((m, x) => Math.max(m, x.id), 0) + 1; list.push(Object.assign(item, {id, emi: {}, created: now()})); }
  put('products', list);
  return id;
}

function deleteProduct(id) {
  put('products', products().filter(p => p.id !== id));
  const latest = get('latest', {}), history = get('history', {});
  Object.keys(latest).forEach(k => { if (k.split('|')[0] === String(id)) delete latest[k]; });
  Object.keys(history).forEach(k => { if (k.split('|')[0] === String(id)) delete history[k]; });
  put('latest', latest); put('history', history);
}

/* rows → products (same columns as the desktop version and your Excel sheet) */
function importRows(rows) {
  if (!rows.length) throw new Error('The file is empty.');
  const head = rows[0].map(h => String(h || '').trim().toLowerCase());
  if (!head.includes('model')) throw new Error('No rows found. The first row must have the column names: model, category, brand, priority, target_price, sale_price, commission, ' + SITES.join(', '));
  let added = 0, updated = 0;
  const byName = {};
  products().forEach(p => { byName[p.model.toLowerCase()] = p.id; });
  for (const row of rows.slice(1)) {
    const r = {};
    head.forEach((h, i) => { r[h] = String(row[i] ?? '').trim(); });
    if (!r.model) continue;
    const links = {};
    SITES.forEach(s => {
      let u = r[s] || '';
      if (u && !/^https?:\/\//i.test(u) && /\.(in|com)\//.test(u)) u = 'https://' + u.replace(/^\/+/, '');
      links[s] = u;
    });
    const id = byName[r.model.toLowerCase()];
    const old = id ? products().find(p => p.id === id) : null;
    saveProduct({id, model: r.model, category: r.category, brand: r.brand, links,
      priority: /^(hot|high|yes|1)$/i.test(r.priority || '') ? 'hot' : 'normal',
      target: r.target_price || r.target, sale_price: r.sale_price || r.selling_price,
      commission: r.commission, active: old ? old.active : true});
    if (id) updated++; else { added++; byName[r.model.toLowerCase()] = products().slice(-1)[0].id; }
  }
  return {added, updated};
}

function sheetUrl(url) {
  if (/docs\.google\.com\/spreadsheets/.test(url) && !/output=csv|\/export/.test(url)) {
    const base = url.split('/edit')[0], gid = (url.match(/gid=(\d+)/) || [])[1] || '0';
    return `${base}/export?format=csv&gid=${gid}`;
  }
  return url;
}

function state() {
  const cfg = settings(), latest = get('latest', {}), st = get('status', {}), t = now();
  const prods = products().map(p => {
    const readings = {};
    Object.keys(p.links).forEach(s => {
      const k = p.id + '|' + s;
      readings[s] = Object.assign({}, latest[k] || {}, {error: (st.errors || {})[k] || ''});
    });
    const b = p.active !== false ? RB.best(p, latest, cfg) : null;
    return Object.assign({}, p, {hot: p.priority === 'hot', emi: p.emi || {}, readings,
      best: b ? {site: b[0], price: b[1].price, effective: b[1].effective} : null,
      deal: p.active !== false ? RB.deal(p, latest, cfg) : null});
  });
  const sites = {};
  SITES.forEach(s => {
    const failing = Object.entries(st.fails || {}).filter(([k, n]) => k.endsWith('|' + s) && n >= 3).length;
    sites[s] = {name: RB.NAMES[s], last_check: (st.lastCheck || {})[s] || null,
      paused_until: ((st.blockedUntil || {})[s] || 0) > t ? st.blockedUntil[s] : null, failing,
      links: prods.filter(p => p.active !== false && p.links[s]).length};
  });
  const checking = A.isChecking();
  let problem = '';
  if (!checking) problem = 'Checking is off on this phone. Turn it on in Settings.';
  else if (!A.notificationsAllowed()) problem = 'Notifications are blocked, so this phone will not alert you. Allow them in Settings.';
  else if (A.batteryLimited()) problem = 'Android may stop checking to save battery. In Settings, tap "Allow checking in the background".';
  return {now: t, products: prods, sites, problem, version: A.version(), category_order: cfg.category_order,
    stats: {checks: st.checks || 0, started: st.started || null, paused: !!cfg.paused, checking, rank_by_offer: !!cfg.rank_by_offer}};
}

function saveSettings(data) {
  const cur = get('settings', {}), D = RB.DEFAULTS;
  for (const [k, v0] of Object.entries(data)) {
    if (!(k in D)) continue;
    let v = v0;
    if (k === 'commission_slabs') {
      v = (v || []).map(r => [r[0] === '' || r[0] === null ? null : +r[0], +r[1]]).filter(r => !isNaN(r[1]))
        .sort((a, b) => (a[0] === null ? Infinity : a[0]) - (b[0] === null ? Infinity : b[0]));
    } else if (Array.isArray(D[k])) v = (Array.isArray(v) ? v : String(v).split('\n')).map(x => String(x).trim()).filter(Boolean);
    else if (typeof D[k] === 'boolean') v = !!v;
    else if (typeof D[k] === 'number') { v = parseFloat(v); if (isNaN(v) || v < 0) throw new Error(k.replace(/_/g, ' ') + ' must be a number.'); }
    cur[k] = v;
  }
  put('settings', cur);
  tell({type: 'reload'});
}

async function localApi(path, body) {
  const [p, q] = path.split('?');
  const qs = new URLSearchParams(q || '');
  switch (p) {
    case '/api/state': return state();
    case '/api/alerts': return get('alerts', []).slice(0, +(qs.get('limit') || 200));
    case '/api/history': {
      const id = qs.get('id'), since = now() - (+(qs.get('days') || 7)) * 86400, h = get('history', {}), out = {};
      Object.entries(h).forEach(([k, pts]) => { const [pid, s] = k.split('|'); if (pid === id) out[s] = pts.filter(x => x[0] >= since); });
      return out;
    }
    case '/api/settings':
      if (body === undefined) return settings();
      saveSettings(body); return {ok: true};
    case '/api/product': {
      if (!String(body.model || '').trim()) throw new Error('Give the model a name.');
      const id = saveProduct(body);
      tell({type: 'check', id});
      return {ok: true, id};
    }
    case '/api/product/delete': deleteProduct(+body.id); tell({type: 'reload'}); return {ok: true};
    case '/api/product/emi': {
      const list = products(), prod = list.find(x => x.id === +body.id);
      if (!prod) throw new Error('Model not found.');
      prod.emi = prod.emi || {};
      if (body.clear) delete prod.emi[body.site];
      else {
        const base = money(body.base), disc = money(body.disc);
        if (!(disc > 0 && base > disc)) throw new Error('The EMI discount must be smaller than the price.');
        prod.emi[body.site] = {pct: Math.round(disc / base * 10000) / 100, ts: now()};
      }
      put('products', list); tell({type: 'check', id: prod.id});
      return {ok: true};
    }
    case '/api/rename': {
      const nu = tidy(body.new);
      if (!nu) return {ok: true, changed: 0};
      let n = 0;
      const list = products().map(x => {
        if (body.field === 'category' && x.category === body.old) { n++; return Object.assign(x, {category: nu}); }
        if (body.field === 'brand' && x.brand === body.old && (!body.category || x.category === body.category)) { n++; return Object.assign(x, {brand: nu}); }
        return x;
      });
      put('products', list);
      return {ok: true, changed: n};
    }
    case '/api/import': {
      let rows;
      if (body.xlsx) rows = await XL.readXlsx(Uint8Array.from(atob(body.xlsx), c => c.charCodeAt(0)).buffer);
      else if (body.text) rows = XL.readCsv(body.text);
      else if (body.url) {
        const text = A.fetchText(sheetUrl(body.url.trim()));
        if (/^ERROR:/.test(text)) throw new Error('Could not open that link: ' + text.slice(7) + '. In Google Sheets use Share › Anyone with the link, or File › Publish to web › CSV.');
        rows = XL.readCsv(text);
      } else throw new Error('Choose a file, paste rows or give a Google Sheet link.');
      const r = importRows(rows);
      tell({type: 'reload'}); tell({type: 'check'});
      return Object.assign({ok: true}, r);
    }
    case '/api/check': tell({type: 'check', id: body && body.id}); return {ok: true};
    default: throw new Error('Not available on the phone: ' + p);
  }
}

/* ---------- Excel files ---------- */
function exportProducts() {
  const rows = [['model', 'category', 'brand', 'priority', 'target_price', 'sale_price', 'commission'].concat(SITES)];
  products().forEach(p => rows.push([p.model, p.category, p.brand, p.priority, p.target, p.sale_price, p.commission]
    .concat(SITES.map(s => p.links[s] || ''))));
  const data = XL.writeXlsx(rows, {sheet: 'products', freeze: [1, 1], widths: [44, 14, 12, 9, 12, 12, 11].concat(SITES.map(() => 40))});
  return A.saveFile('rateboard-products.xlsx', XL.toBase64(data), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', true);
}

function exportPrices(ids) {
  const S = state(), want = new Set(ids || []);
  const order = {}; (S.category_order || []).forEach((c, i) => { order[c] = i; });
  const prods = S.products.filter(p => p.active !== false && (!want.size || want.has(p.id)))
    .sort((a, b) => (order[a.category] ?? 99) - (order[b.category] ?? 99) || a.category.localeCompare(b.category) || a.brand.localeCompare(b.brand) || a.model.localeCompare(b.model));
  const used = SITES.filter(s => prods.some(p => p.links[s]));
  const stamp = new Date().toLocaleString('en-IN', {day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'});
  const head = ['Category', 'Brand', 'Model', 'Buy from', 'Buy price', 'Commission', 'Total cost', 'Our selling price', 'Profit', 'Margin %'];
  used.forEach(s => { const n = RB.NAMES[s]; head.push(`${n} price`, `${n} final`, `${n} stock`, `${n} delivery`, `${n} offer`); });
  const rows = [[{v: 'Rate Board prices, ' + stamp, bold: true}], head];
  const M = v => (v === null || v === undefined ? null : {v, money: true});
  prods.forEach(p => {
    const d = p.deal || {};
    const row = [p.category, p.brand, p.model, d.site ? RB.NAMES[d.site] : '', M(d.buy), M(d.site ? d.commission : null), M(d.cost),
      M(p.sale_price), M(d.profit), d.margin === undefined ? null : {v: d.margin / 100, pct: true}];
    used.forEach(s => {
      const x = p.readings[s] || {};
      if (!p.links[s]) { row.push(null, null, '', '', ''); return; }
      const stock = x.in_stock === true ? 'In stock' : x.in_stock === false ? 'Out of stock' : (x.ts ? 'Unknown' : '');
      row.push(M(x.price), M(x.effective || x.price), stock, x.in_stock !== false ? (x.delivery || '') : '', x.final_how || x.best_offer || '');
    });
    rows.push(row);
  });
  const data = XL.writeXlsx(rows, {sheet: 'Prices', headerRow: 1, freeze: [3, 2], filter: true,
    widths: [14, 12, 44, 14, 12, 12, 12, 14, 11, 9].concat(...used.map(() => [12, 12, 12, 24, 36]))});
  const name = 'rateboard-prices-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + '.xlsx';
  return A.saveFile(name, XL.toBase64(data), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', true);
}

root.localApi = localApi;
root.exportProducts = exportProducts;
root.exportPrices = exportPrices;
})(window);
