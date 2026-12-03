/* Rate Board background checker. Runs in a hidden page inside the app's background service.
   The Android side calls tick() every few seconds, loads one shop page at a time and hands
   back what extract.js read via onScrape(). Everything else (decisions, alerts) is here. */
(function () {
'use strict';
const A = window.Android;                        // the app's bridge (storage, page loader, notifications)
const now = () => Date.now() / 1000;
const load = (k, d) => { try { const v = A.get(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
const save = (k, v) => A.set(k, JSON.stringify(v));
const NAMES = RB.NAMES, inr = RB.inr;

let cfg = {}, products = [], byId = {};
let latest = load('latest', {});
let history = load('history', {});
let alerts = load('alerts', []);
let st = Object.assign({errors: {}, fails: {}, lastCheck: {}, blockedUntil: {}, blockLevel: {}, checks: 0,
  lastAlert: {}, modelAlerts: {}, urgentSent: {}, pendingJump: {}, lastSaved: {}}, load('status', {}));
st.started = now();
st.checks = 0;
const due = {}, siteNext = {};
const busy = {};                                 // token -> page being read

function reload() {
  cfg = Object.assign({}, RB.DEFAULTS, load('settings', {}));
  products = load('products', []).filter(p => p.active !== false && p.links && Object.keys(p.links).length);
  byId = {};
  products.forEach(p => { byId[p.id] = p; });
  const wanted = new Set();
  products.forEach(p => Object.keys(p.links).forEach(s => wanted.add(p.id + '|' + s)));
  Object.keys(due).forEach(k => { if (!wanted.has(k)) delete due[k]; });
  wanted.forEach(k => { if (!(k in due)) due[k] = now(); });
  const all = new Set(load('products', []).map(p => String(p.id)));
  Object.keys(latest).forEach(k => { if (!all.has(k.split('|')[0])) delete latest[k]; });
  Object.keys(history).forEach(k => { if (!all.has(k.split('|')[0])) delete history[k]; });
}

function interval(p) { return parseFloat(p.priority === 'hot' ? cfg.hot_minutes : cfg.normal_minutes) * 60 * (0.8 + Math.random() * 0.4); }
function gap(site) { return parseFloat(cfg['gap_' + site] ?? cfg.gap_default) * (0.7 + Math.random() * 0.7); }

function persist() {
  save('latest', latest); save('alerts', alerts.slice(0, 300)); save('status', st); save('history', history);
}

/* ---------- picking the next page ---------- */
function tick() {
  const t = now(), limit = (parseFloat(cfg.page_timeout_seconds) || 45) + 40;
  for (const [tok, b] of Object.entries(busy)) if (t - b.started > limit) onScrape(tok, JSON.stringify({error: 'timeout'}));
  if (cfg.paused) return;
  // one page per site at a time, several sites side by side
  const cap = Math.max(1, Math.min(7, parseInt(cfg.parallel_sites, 10) || 3));
  const busySites = new Set(Object.values(busy).map(b => b.site));
  while (busySites.size < cap) {
    let pick = null;
    for (const [k, when] of Object.entries(due)) {
      const site = k.split('|')[1];
      if (busySites.has(site) || when > t || (st.blockedUntil[site] || 0) > t || (siteNext[site] || 0) > t) continue;
      if (!pick || when < pick[1]) pick = [k, when];
    }
    if (!pick) return;
    const [pid, site] = pick[0].split('|');
    const prod = byId[pid];
    if (!prod) { delete due[pick[0]]; continue; }
    const token = Math.random().toString(36).slice(2) + Date.now();
    busy[token] = {key: pick[0], site, started: t};
    busySites.add(site);
    st.lastCheck[site] = t;
    A.scrape(token, site, prod.links[site], JSON.stringify({site, sel: RB.SELECTORS[site] || {},
      timeout: parseFloat(cfg.page_timeout_seconds) || 45}));
  }
}

function onScrape(token, json) {
  const b = busy[token];
  if (!b) return;
  delete busy[token];
  const key = b.key, [pid, site] = key.split('|'), prod = byId[pid];
  siteNext[site] = now() + gap(site);
  if (!prod) return;
  let raw;
  try { raw = JSON.parse(json); } catch (e) { raw = {error: 'unreadable page result'}; }
  let soon = false;
  try {
    if (raw.error) throw Object.assign(new RB.TempError(raw.error), {native: true});
    const r = RB.parse(raw, site, (cfg.my_banks || []).length ? cfg.my_banks : null);
    RB.addEmi(site, r, prod, cfg);
    st.fails[key] = 0; st.blockLevel[site] = 0; delete st.errors[key];
    handle(prod, site, prod.links[site], r);
  } catch (e) {
    if (e instanceof RB.Blocked) { onBlocked(site, e.message); persist(); return; }
    soon = onError(prod, site, key, e);
  }
  if (soon) due[key] = now() + 40 + Math.random() * 50;
  else if (st.pendingJump[key] || (latest[key] || {}).suspect) due[key] = now() + 25 + Math.random() * 15;
  else due[key] = now() + interval(prod);
  persist();
}

function onBlocked(site, why) {
  Object.keys(due).filter(k => k.endsWith('|' + site)).forEach(k => { st.errors[k] = 'robot check, paused'; });
  const lvl = (st.blockLevel[site] || 0) + 1;
  st.blockLevel[site] = lvl;
  const mins = Math.min(60, 10 * Math.pow(2, lvl - 1));
  st.blockedUntil[site] = now() + mins * 60;
  A.log(`${site} blocked (${why}), pausing ${mins} min`);
  alert(null, 'blocked', `${NAMES[site]} is showing a robot check`, [`Pausing ${NAMES[site]} for ${mins} minutes.`], '', !!cfg.alert_system);
}

function onError(prod, site, key, e) {
  const n = (st.fails[key] || 0) + 1;
  st.fails[key] = n;
  let msg = String(e.message || e).split('\n')[0].slice(0, 160);
  const temporary = e instanceof RB.TempError || /net::|timeout|ERR_/i.test(msg);
  if (/net::|ERR_/.test(msg)) msg = 'connection dropped or site error page, retrying';
  st.errors[key] = msg;
  A.log(`${prod.model} / ${site} failed (${n}): ${msg}`);
  if (n === (temporary ? 5 : 3)) {
    alert(prod.id, 'error', `Can't read ${NAMES[site]} for ${prod.model}`, [`${n} tries in a row. ${msg}`,
      temporary ? 'The site keeps refusing or erroring. It may be limiting automated visits; try a longer wait for this site in Settings.'
        : 'The link may be wrong or the page may have changed.'], prod.links[site], !!cfg.alert_system);
  }
  return temporary;
}

/* ---------- decisions (engine.py handle) ---------- */
function notRepeat(key, kind, value) {
  const k = key + '#' + kind, last = st.lastAlert[k];
  if (last && last[0] === value && now() - last[1] < 1800) return false;
  st.lastAlert[k] = [value, now()];
  return true;
}

function addHistory(key, r, force) {
  const h = history[key] || (history[key] = []);
  const lastPt = h[h.length - 1];
  const changed = !lastPt || lastPt[1] !== r.price || lastPt[2] !== (r.in_stock === null ? null : r.in_stock ? 1 : 0) || lastPt[3] !== r.effective;
  if (!changed && !force && now() - (st.lastSaved[key] || 0) < 3600) return;
  st.lastSaved[key] = now();
  h.push([Math.round(r.ts), r.price, r.in_stock === null ? null : (r.in_stock ? 1 : 0), r.effective || null]);
  const cutoff = now() - 31 * 86400;
  while (h.length && (h[0][0] < cutoff || h.length > 3000)) h.shift();
}

function usualPrice(key) {
  const since = now() - 3 * 86400;
  const vals = (history[key] || []).filter(x => x[0] >= since && x[1] > 0 && x[2] !== 0).map(x => x[1]).sort((a, b) => a - b);
  return vals.length >= 3 ? vals[Math.floor(vals.length / 2)] : null;
}

function handle(prod, site, url, r) {
  const key = prod.id + '|' + site, prev = latest[key];
  if (r.in_stock === false && r.source === 'text') { r.price = null; r.effective = null; }
  // A sudden big RISE is usually a misread: keep the old price and re-check before believing it
  const pp0 = (prev || {}).price;
  if (r.price && pp0 && r.price > pp0 * 1.25) {
    const seen = st.pendingJump[key];
    if (!(seen && Math.abs(seen - r.price) <= r.price * 0.02)) { st.pendingJump[key] = r.price; return; }
  }
  delete st.pendingJump[key];
  const others = Object.entries(latest).filter(([k, x]) => k.startsWith(prod.id + '|') && k !== key && x.price && !x.suspect)
    .map(([, x]) => x.price).sort((a, b) => a - b);
  if (r.price && others.length) {
    const mid = others[Math.floor(others.length / 2)];
    if (r.price > mid * 2.5) throw new Error(`read ${inr(r.price)}, which looks wrong next to other sites (~${inr(mid)}). Open the page to check.`);
    if (r.price < mid * 0.4) {
      // far below every other site: a price-error deal or a misread. Alert now, re-check in ~30 s.
      r.others_mid = mid;
      if (prev && prev.suspect && Math.abs(r.price - prev.price) <= prev.price * 0.02) r.confirmed_low = true;
      else r.suspect = true;
    }
  }
  r.ts = now(); r.url = url;
  if (prev && r.price && prev.price && r.price !== prev.price) { r.prev_price = prev.price; r.changed_at = r.ts; }
  else if (prev) { r.prev_price = prev.prev_price; r.changed_at = prev.changed_at; }
  latest[key] = r;
  addHistory(key, r, false);
  st.checks++;
  if (!prev) return;

  const name = NAMES[site], minDrop = parseFloat(cfg.min_drop_rupees) || 0;
  const p = r.price, pp = prev.price, events = [];
  let kind = '';
  if (r.suspect) {
    if (notRepeat(key, 'suspect', p)) { events.push(`Very low price on ${name}: ${inr(p)} (other sites ~${inr(r.others_mid)}). Could be a price error or a misread. Open it now; checking again in 30 seconds.`); kind = 'drop'; }
  } else if (r.confirmed_low && notRepeat(key, 'confirmed', p)) {
    events.push(`Confirmed on second check: ${name} shows ${inr(p)} (other sites ~${inr(r.others_mid)}).`); kind = 'drop';
  } else if (p && pp && pp - p >= minDrop && (pp - p) / pp * 100 >= (parseFloat(cfg.min_drop_percent) || 0) && notRepeat(key, 'drop', p)) {
    events.push(`${name} dropped to ${inr(p)} (was ${inr(pp)}, down ${inr(pp - p)})` + ((pp - p) / pp > 0.3 ? '. Big drop.' : '')); kind = 'drop';
  } else if (p && pp && p - pp >= minDrop && cfg.alert_price_rise) {
    events.push(`${name} went up to ${inr(p)} (was ${inr(pp)})`); kind = kind || 'rise';
  }
  if (r.in_stock === true && prev.in_stock === false && cfg.alert_back_in_stock) { events.push(`Back in stock on ${name}` + (p ? ` at ${inr(p)}` : '')); kind = kind || 'stock'; }
  if (r.in_stock === false && prev.in_stock === true && cfg.alert_out_of_stock) { events.push(`Out of stock on ${name}`); kind = kind || 'oos'; }
  const e = r.effective, pe = prev.effective;
  if (cfg.alert_better_offer && e && p === pp && (pe || pp) - e >= minDrop && notRepeat(key, 'offer', e)) {
    events.push(`Better card or coupon offer on ${name}: about ${inr(e)} after offer (was ${inr(pe || pp)})`); kind = kind || 'offer';
  }
  const t = prod.target;
  if (t && p && p <= t && !(pp && pp <= t)) { events.push(`Target ${inr(t)} reached on ${name}: ${inr(p)}`); kind = kind || 'target'; }
  try { checkUrgent(prod, site, r, kind); } catch (ex) { A.log('urgent check failed: ' + ex.message); }
  if (!events.length) return;
  const b = RB.best(prod, latest, cfg);
  const isLowest = !!(b && b[0] === site && r.in_stock !== false);
  if (isLowest) events.push('Now the lowest price across all sites.');
  const always = kind === 'target' || r.suspect || r.confirmed_low;
  let send = true;
  if (!always) {
    if (cfg.alert_only_lowest !== false && !isLowest) send = false;
    const cool = (parseFloat(cfg.model_cooldown_minutes) || 0) * 60, last = st.modelAlerts[prod.id];
    const low = b ? b[1].price : null;
    if (send && cool && last && now() - last[0] < cool && !(low && last[1] && low < last[1])) send = false;
  }
  if (send && b) st.modelAlerts[prod.id] = [now(), b[1].price];
  alert(prod.id, kind, prod.model, events.concat(compare(prod)), url, send, r.suspect || r.confirmed_low);
}

function compare(prod) {
  const rows = Object.keys(prod.links).map(s => [s, latest[prod.id + '|' + s]]);
  const order = x => (!x || !x.price) ? [2, 0] : [x.in_stock !== false ? 0 : 1, RB.rankValue(x, cfg)];
  rows.sort((a, b) => { const A1 = order(a[1]), B1 = order(b[1]); return A1[0] - B1[0] || A1[1] - B1[1]; });
  const out = [];
  rows.forEach(([s, x], i) => {
    if (!x) { out.push(`${NAMES[s]}: not checked yet`); return; }
    if (!x.price) { out.push(`${NAMES[s]}: out of stock`); return; }
    let line = `${i === 0 && x.in_stock !== false ? 'Lowest: ' : ''}${NAMES[s]} ${inr(x.price)}`;
    if (x.in_stock === false) line += ' (out of stock)';
    if (x.effective && x.effective < x.price) line += `, about ${inr(x.effective)} with offer`;
    out.push(line);
  });
  return out;
}

function checkUrgent(prod, site, r, kind) {
  const p = r.price;
  if (cfg.urgent_on === false || !p || r.in_stock === false) return;
  const key = prod.id + '|' + site;
  const usual = usualPrice(key) || (latest[key] || {}).prev_price;
  const pct = parseFloat(cfg.urgent_drop_percent) || 15;
  let reason = '';
  if (usual && p <= usual * (1 - pct / 100)) reason = `${Math.round((usual - p) / usual * 100)}% below usual`;
  else if (kind === 'target') reason = 'target price reached';
  else if (r.suspect || r.confirmed_low) reason = 'very low price' + (r.confirmed_low ? ' (confirmed)' : ', checking again');
  if (!reason) return;
  const last = st.urgentSent[prod.id];
  if (last && now() - last[0] < 1800 && p >= last[1]) return;
  st.urgentSent[prod.id] = [now(), p];
  sendUrgent(prod, site, p, usual, reason, false);
}

function sendUrgent(prod, site, price, usual, reason, test) {
  const model = prod ? prod.model : 'Apple iPad A16 (test)';
  const name = site ? NAMES[site] : 'Flipkart';
  const lines = [`${inr(price)} on ${name}` + (usual ? ` (usually ${inr(usual)})` : '') + `, ${reason}`];
  if (prod) alert(prod.id, 'urgent', 'URGENT: ' + model, lines.concat(compare(prod)), prod.links[site], true, true);
  else A.notify(JSON.stringify({title: 'URGENT TEST: ' + model, body: lines.join('\n'), url: '', urgent: true, id: 'urgent-test'}));
}

function alert(pid, kind, title, lines, url, push, urgent) {
  alerts.unshift({ts: now(), pid, kind, title, lines, url: url || '', sent: push ? 1 : 0});
  if (alerts.length > 300) alerts.length = 300;
  if (push) A.notify(JSON.stringify({title, body: lines.slice(0, 4).join('\n'), url: url || '', urgent: !!(urgent || kind === 'urgent'),
    id: (kind === 'urgent' ? 'urgent-' : 'deal-') + (pid || 'sys')}));
}

/* ---------- commands from the screen ---------- */
function engineCommand(json) {
  const c = JSON.parse(json);
  if (c.type === 'reload') reload();
  else if (c.type === 'check') {
    reload();
    Object.keys(due).forEach(k => { if (!c.id || k.split('|')[0] === String(c.id)) due[k] = 0; });
    Object.keys(siteNext).forEach(s => { siteNext[s] = 0; });
  } else if (c.type === 'unblock') { st.blockedUntil = {}; st.blockLevel = {}; }
  else if (c.type === 'testUrgent') sendUrgent(null, null, 34900, 47490, 'test', true);
  persist();
}

reload();
window.tick = tick;
window.onScrape = onScrape;
window.engineCommand = engineCommand;
window.__engine = {get due() { return due; }, get latest() { return latest; }, get alerts() { return alerts; }, get st() { return st; }, handle, usualPrice};
A.log('engine ready: ' + products.length + ' products');
})();
