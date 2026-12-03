/* Rate Board core logic: reading a product page, offers, delivery, final price, profit.
   A straight port of the desktop version (sites.py / engine.py), so every fix carries over.
   Used by both the background checker (engine.html) and the screen (index.html). */
(function (root) {
'use strict';

const SITES = ['amazon', 'flipkart', 'croma', 'reliance', 'apple', 'zepto', 'blinkit'];
const NAMES = {amazon: 'Amazon', flipkart: 'Flipkart', croma: 'Croma', reliance: 'Reliance Digital',
  apple: 'Apple', zepto: 'Zepto', blinkit: 'Blinkit'};

const SELECTORS = {
  amazon: {
    price: ['#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen',
      '#corePriceDisplay_desktop_feature_div .a-price .a-offscreen',
      '#corePrice_feature_div .a-price .a-offscreen',
      '#apex_desktop .a-price .a-offscreen',
      '#tp_price_block_total_price_ww .a-offscreen'],
    mrp: ['#corePriceDisplay_desktop_feature_div .a-price.a-text-price .a-offscreen',
      '#corePriceDisplay_desktop_feature_div .basisPrice .a-offscreen'],
    stock: ['#availability', '#outOfStock'],
    delivery: ['#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE', '#deliveryBlockMessage',
      '#mir-layout-DELIVERY_BLOCK'],
    offers: ['#itembox-InstantBankDiscount', '#itembox-NoCostEmi', '#itembox-Partner',
      '#itembox-CashBack', '#vsxoffers_feature_div', '#promoPriceBlockMessage_feature_div',
      '#couponFeature', '#inemi_feature_div'],
  },
  croma: {price: ['#pdp-product-price', '.pdp-price .amount', '.new-price .amount'],
    mrp: ['#old-price', '.old-price .amount'], stock: [], offers: []},
  reliance: {price: ['.pdp__offerPrice', '.pdp__price--new'], mrp: ['.pdp__mrp'], stock: [], offers: []},
  flipkart: {price: [], mrp: [], stock: [], offers: []},
  apple: {price: [], mrp: [], stock: [], offers: []},
  zepto: {price: [], mrp: [], stock: [], offers: []},
  blinkit: {price: [], mrp: [], stock: [], offers: []},
};

class Blocked extends Error {}
class TempError extends Error {}

const CUR = '(?:₹|Rs\\.?|INR)\\s?';
const R = (src, flags) => new RegExp(src, flags);
const MONEY_G = () => R(CUR + '([\\d,]+(?:\\.\\d{1,2})?)', 'gi');
const MONEY_RE = R(CUR + '([\\d,]+(?:\\.\\d{1,2})?)', 'i');
const PCT_RE = /(\d{1,2}(?:\.\d+)?)\s?%/;
const UPTO_G = () => R('(?:up\\s?to|max(?:imum)?(?:\\s+discount)?(?:\\s+of)?)\\s*' + CUR + '([\\d,]+(?:\\.\\d+)?)', 'gi');
const MIN_G = () => R('(?:min(?:imum)?\\.?|orders?|purchases?|transactions?|txn|cart value|spend(?:s|ing)?)\\s*' +
  '(?:value|amount)?\\s*(?:of|above|over|worth|:)?\\s*' + CUR + '([\\d,]+(?:\\.\\d+)?)', 'gi');
const PIN_OOS_RE = /not available for (?:your|this|the entered) pin ?code|not deliverable|cannot be delivered|not available at your location|unavailable at this location|not available in your area|does not deliver to|currently not serviceable/i;
const OOS_RE = /currently unavailable|out of stock|sold out|temporarily unavailable|coming soon|notify me|not available at your location|unavailable at this location/i;
const BLOCK_RE = /robot check|enter the characters you see|captcha|access denied|are you a human|unusual traffic|request blocked|verify you are human|pardon our interruption/i;
const TEMP_RE = /^\s*error\s*$|something went wrong|server error|try again later|service unavailable|page not responding|^\s*(502|503|504)\b|continue shopping|click the button below/i;
const BANK_SRC = '\\b(HDFC|ICICI|SBI|Axis|Kotak|IDFC|Yes Bank|RBL|AU Bank|OneCard|BOB|Bank of Baroda|' +
  'IndusInd|Federal|HSBC|Standard Chartered|Citi|Amex|American Express|DBS|Canara|PNB|' +
  'Union Bank|Bajaj|Amazon Pay|IDBI|Bank of India|Indian Bank|Bandhan|DCB|SBM|Jupiter|Slice|' +
  'J ?& ?K Bank|Jammu (?:and|&) Kashmir Bank|South Indian Bank|Karur Vysya|Saraswat|IDFC FIRST)\\b';
const BANK_RE = R(BANK_SRC, 'i');
const SPLIT_RE = /\s*(?=Bank Offer|No Cost EMI|Cashback|Partner Offers?|Special Price|Coupons?\b)/;
const NOT_NOW_RE = /neu ?coins|super ?coins|reward points|\bpoints\b|\bunlock|next (?:order|purchase|booking|transaction)|on your next|future (?:order|purchase)|after (?:delivery|purchase)|post[- ]?purchase|redeem later|valid on next/i;
const OFFER_HINT = /bank|card|emi|coupon|cashback|instant discount|offer/i;
const OTHER_ITEM_RE = R(CUR + '[\\d,]+(?:\\.\\d+)?\\W{0,3}(?:with|after|using) (?:the )?(?:(?:\\d+ |bank |card )?offers?|no[- ]?cost emi)\\b', 'i');
const NOT_PRICE_BEFORE = /buy at|effective|net price|after (?:bank )?offers?|with (?:bank )?offers?|emi|per month|save|saving|extra|cashback|exchange|coupon|up ?to|off on|min(?:imum)?|orders? (?:of|above)/i;
const NOT_PRICE_AFTER = /^\s*(?:\/|per\b|x\s*\d|off\b|cashback|discount|emi|\/month|\/mo)/i;

function num(s) {
  if (s === null || s === undefined) return null;
  const m = String(s).match(/\d[\d,]*(?:\.\d+)?/);
  if (!m) return null;
  const v = parseFloat(m[0].replace(/,/g, ''));
  return isNaN(v) ? null : v;
}

function fromLd(blocks) {
  const found = {price: null, avail: null};
  const walk = o => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    const t = o['@type'];
    const types = Array.isArray(t) ? t : [t];
    if (types.includes('Product') || types.includes('ProductGroup')) {
      const offers = o.offers;
      for (const off of (Array.isArray(offers) ? offers : [offers])) {
        if (!off || typeof off !== 'object') continue;
        const p = off.price || off.lowPrice;
        if (p && found.price === null) found.price = num(p);
        const a = String(off.availability || '');
        if (a && found.avail === null) found.avail = ['InStock', 'PreOrder', 'LimitedAvailability', 'OnlineOnly'].some(w => a.includes(w));
      }
    }
    for (const k of ['@graph', 'mainEntity']) if (k in o) walk(o[k]);
  };
  for (const b of blocks || []) { try { walk(JSON.parse(b)); } catch (e) { /* not JSON */ } }
  return [found.price, found.avail];
}

function priceFromText(title, text) {
  let start = 0;
  const name = (title || '').split(/[|:]/)[0].trim().slice(0, 30);
  if (name.length >= 8) { const i = text.indexOf(name); if (i >= 0) start = i; }
  const re = MONEY_G(); re.lastIndex = start;
  let m;
  while ((m = re.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 30), m.index).split('\n').pop();
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 25).split('\n')[0];
    if (NOT_PRICE_BEFORE.test(before) || NOT_PRICE_AFTER.test(after)) continue;
    const v = num(m[1]);
    if (v && v >= 100) return v;
  }
  return null;
}

function offerLines(text) {
  const out = [];
  for (let line of text.slice(0, 20000).split('\n')) {
    line = line.trim();
    if (line.length >= 12 && line.length <= 250 && OFFER_HINT.test(line) && (MONEY_RE.test(line) || line.includes('%'))) out.push(line);
  }
  return out.slice(0, 25);
}

function allMatches(re, s) { return [...s.matchAll(re)].map(m => m[1]); }

function discountValue(line, price) {
  if (!price) return 0;
  const mins = allMatches(MIN_G(), line).map(num);
  if (mins.some(v => v && price < v)) return 0;
  const upto = allMatches(UPTO_G(), line).map(num);
  const pct = line.match(PCT_RE);
  let d;
  if (pct) {
    d = price * parseFloat(pct[1]) / 100;
    if (upto.length) d = Math.min(d, Math.max(...upto));
  } else {
    const vals = allMatches(MONEY_G(), line).map(num).filter(v => v && !mins.includes(v));
    d = vals.length ? Math.max(...vals) : 0;
  }
  return (d > 0 && d <= price * 0.4) ? d : 0;
}

const BANK_ALIASES = {'bob': 'bank of baroda', 'american express': 'amex', 'citi': 'citibank', 'idfc first': 'idfc',
  'jammu and kashmir bank': 'j&k bank', 'jammu & kashmir bank': 'j&k bank'};
const alias = b => BANK_ALIASES[b.toLowerCase()] || b.toLowerCase();

function bankNames(line) {
  const out = new Set();
  for (const b of allMatches(R(BANK_SRC, 'gi'), line)) {
    let n = alias(b);
    if (n === 'amazon pay' || n === 'bajaj') continue;
    if (/^j ?& ?k bank$/.test(n)) n = 'j&k bank';
    out.add(n);
  }
  return out;
}

function parseOffers(lines, price, myBanks) {
  const mine = new Set((myBanks || []).map(alias));
  let best = 0, bestLine = '', coupon = 0, couponLine = '';
  const emi = [], banks = [], seen = new Set(), byBank = {}, emiBanks = new Set();
  let pieces = [];
  for (const line of lines) pieces = pieces.concat(line.split(/\s+/).join(' ').trim().split(SPLIT_RE));
  for (let line of pieces) {
    line = line.trim();
    if (line.length < 8 || seen.has(line)) continue;
    seen.add(line);
    const low = line.toLowerCase();
    if (NOT_NOW_RE.test(line)) continue;                    // e.g. "Unlock Apple coupon • 10% off": a later order
    if (OTHER_ITEM_RE.test(line) && !/\boff\b|discount|save/.test(low)) continue;   // another product's price
    if (low.includes('emi') && !/instant discount|discount on|cashback|flat|% off/.test(low)) {
      if (emi.length < 2) emi.push(line);
      if (/no[- ]?cost/.test(low)) bankNames(line).forEach(b => emiBanks.add(b));
      continue;
    }
    if (low.includes('coupon')) {
      // only lines saying how much is taken off; "You pay ₹8,378 with coupon" is an amount you pay
      if (/off|save|discount|apply|extra/.test(low) && !R('you pay|pay ' + CUR, 'i').test(line)) {
        const d = discountValue(line, price);
        if (d > coupon) { coupon = d; couponLine = line; }
      }
      continue;
    }
    if (BANK_RE.test(line) || low.includes('card') || /instant discount|bank offer/.test(low)) {
      const named = bankNames(line);
      if (mine.size && named.size && ![...named].some(b => mine.has(b))) {
        if (banks.length < 6 && discountValue(line, price)) banks.push(line + ' (not your card)');
        continue;
      }
      const d = discountValue(line, price);
      if (d) {
        if (banks.length < 6) banks.push(line);
        const isCashback = low.includes('cashback') && !/instant|discount of|flat/.test(low);
        if (!isCashback) {
          for (const b of (named.size ? [...named] : [''])) byBank[b] = Math.max(byBank[b] || 0, d);
          if (d > best) { best = d; bestLine = line; }
        }
      }
    }
  }
  const rounded = {};
  for (const [k, v] of Object.entries(byBank)) rounded[k] = Math.round(v);
  return {bank_discount: best, best_offer: bestLine, coupon, coupon_text: couponLine, emi, bank_offers: banks,
    by_bank: rounded, emi_banks: [...emiBanks].sort()};
}

const DELIV_RE = /deliver(?:y|ed)\b.{0,40}\b(?:by|on|in|tomorrow|today|tonight|within)\b|\b(?:get it|arrives?|delivered)\b.{0,15}\b(?:by|on|tomorrow|today|tonight)\b|\b(?:free|fastest|express|standard) delivery\b.{0,30}\d|^\s*(?:delivery in )?\d+\s*(?:mins?|minutes)\b/i;
const NOT_DELIV_RE = /orders? (?:over|above)|eligible|return|replacement|install|charges?\b|check delivery|enter (?:your )?pin|delivery options for|not deliverable|cannot be delivered|shown in checkout|details for your area/i;
const MONTHS = {jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12};
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

function deliveryDays(line, today) {
  today = today || new Date();
  const t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const low = line.toLowerCase().replace(/order within.*/, '');
  if (low.includes('tomorrow')) return 1;
  if (/\b\d+\s*(?:mins?|minutes|hrs?|hours)\b|\btoday\b|\btonight\b/.test(low)) return 0;
  const m = low.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/) ||
    low.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})\b/);
  if (m) {
    const [a, b] = [m[1], m[2]];
    const [day, mon] = /^\d/.test(a) ? [parseInt(a, 10), MONTHS[b]] : [parseInt(b, 10), MONTHS[a]];
    if (day < 1 || day > 31) return null;
    let d = Date.UTC(today.getFullYear(), mon - 1, day);
    if (new Date(d).getUTCDate() !== day) return null;
    if (d < t0 - 7 * 86400000) d = Date.UTC(today.getFullYear() + 1, mon - 1, day);   // "2 Jan" seen in late December
    return Math.round((d - t0) / 86400000);
  }
  const wd = (today.getDay() + 6) % 7;   // Monday = 0, like Python
  for (let i = 0; i < DAYS.length; i++) {
    const name = DAYS[i];
    if (R('\\b' + name.slice(0, 3) + '(?:' + name.slice(3) + ')?\\b').test(low)) return ((i - wd) % 7 + 7) % 7 || 7;
  }
  return null;
}

function deliveryInfo(box, text, today) {
  const lines = ((box || '') + '\n' + text.slice(0, 30000)).split('\n').map(l => l.split(/\s+/).join(' ').trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length >= 5 && line.length <= 140 && DELIV_RE.test(line) && !NOT_DELIV_RE.test(line)) {
      const days = deliveryDays(line, today);
      if (days === null && line.length < 40) {
        // Flipkart writes "Delivery by" and puts "9 Oct, Thursday" on the next line
        for (const extra of [1, 2]) {
          const joined = lines.slice(i, i + 1 + extra).join(' ');
          const dd = deliveryDays(joined, today);
          if (dd !== null && joined.length <= 100) return {delivery: joined, delivery_days: dd};
        }
        continue;
      }
      return {delivery: line, delivery_days: days};
    }
  }
  return {delivery: '', delivery_days: null};
}

function noCostMonthly(text) {
  const m = text.match(R('no[- ]?cost emi[^\\n]{0,40}?' + CUR + '([\\d,]+(?:\\.\\d+)?)\\s*(?:/-)?\\s*(?:per month|/\\s*month|/\\s*mo\\b|p\\.?m\\b|a month|x\\s*\\d)', 'i'));
  return m ? num(m[1]) : null;
}
function emiSavingsCap(text) {
  const m = text.match(R('up ?to\\s*' + CUR + '([\\d,]+(?:\\.\\d+)?)[^\\n]{0,25}?interest sav', 'i'));
  return m ? num(m[1]) : null;
}

/* raw = what extract.js collected on the page; returns a reading or throws */
function parse(raw, site, myBanks, today) {
  const text = raw.text || '';
  const title = raw.title || '';
  const [ldPrice, ldAvail] = fromLd(raw.ld || []);
  let price = null, source = '';
  for (const [val, src] of [[raw.price, 'page'], [ldPrice, 'data'], [raw.metaPrice, 'data']]) {
    const v = num(val);
    if (v && v >= 50) { price = v; source = src; break; }
  }
  const stockText = raw.stock || '';
  let inStock;
  if (PIN_OOS_RE.test(text.slice(0, 12000))) inStock = false;
  else if (stockText) inStock = !OOS_RE.test(stockText);
  else if (ldAvail !== null) inStock = ldAvail;
  else if (OOS_RE.test(text.slice(0, 6000))) inStock = false;
  else if (raw.buy) inStock = true;
  else inStock = null;

  if (price === null) {
    if (BLOCK_RE.test(title + '\n' + text.slice(0, 2000))) throw new Blocked(title.slice(0, 80) || 'robot check');
    const v = priceFromText(title, text);
    if (v) { price = v; source = 'text'; }
  }
  if (price === null && inStock !== false) {
    if (TEMP_RE.test(title) || TEMP_RE.test(text.slice(0, 1500))) throw new TempError(`site showed an error page ('${title.slice(0, 40)}'), will retry soon`);
    throw new Error(`price not found on page (title: '${title.slice(0, 60)}')`);
  }
  const offerText = (raw.offers || '') + '\n' + text.slice(0, 25000);
  const offers = parseOffers((raw.offers || '').split('\n').concat(offerLines(text)), price, myBanks);
  let effective = null;
  if (price) {
    effective = Math.round(price - offers.bank_discount - offers.coupon);
    if (effective >= price) effective = null;
  }
  const mrp = num(raw.mrp);
  const dbg = [...new Set(((raw.offers || '') + '\n' + text.slice(0, 30000)).split('\n').map(x => x.split(/\s+/).join(' ').trim()))]
    .filter(l => l.length >= 8 && l.length <= 200 && /discount|offer|bank|emi|coupon|cashback/i.test(l)).slice(0, 20);
  return Object.assign({
    price, mrp: (mrp && price && mrp > price) ? mrp : null, in_stock: inStock, effective, source,
    best_offer: offers.best_offer, coupon: offers.coupon_text, emi: offers.emi, bank_offers: offers.bank_offers,
    bank_discount: Math.round(offers.bank_discount), coupon_value: Math.round(offers.coupon),
    by_bank: offers.by_bank, emi_banks: offers.emi_banks,
  }, deliveryInfo(raw.delivery || '', text, today), {
    offer_debug: dbg,
    no_cost_emi: /no[- ]?cost emi|\bncemi\b/i.test(offerText),
    emi_monthly: noCostMonthly(offerText),
    emi_cap: emiSavingsCap(offerText),
  });
}

/* ---------- final price, profit, ranking (engine.py) ---------- */
function inr(v) { return v === null || v === undefined ? '-' : '₹' + Math.round(v).toLocaleString('en-IN'); }

function emiFn(site, r, prod, cfg) {
  const own = ((prod || {}).emi || {})[site];
  if (own) return [a => a * parseFloat(own.pct) / 100, `from your checkout, ${own.pct}%`];
  const rate = parseFloat(cfg['emi_rate_' + site] || 0) || 0;
  if (rate <= 0) return [null, ''];
  let months = parseInt(cfg.emi_months || 6, 10) || 6;
  const base = (r.price || 0) - (r.coupon_value || 0);
  const monthly = r.emi_monthly;
  if (monthly && Math.round(base / monthly) >= 2 && Math.round(base / monthly) <= 24) months = Math.round(base / monthly);
  const mr = rate / 1200, g = Math.pow(1 + mr, months), k = 1 - (g - 1) / (months * mr * g);
  const cap = r.emi_cap;
  const note = `${months} months at ${rate}%` + (cap ? `, site cap ${inr(cap)}` : '');
  return [a => (cap ? Math.min(a * k, cap) : a * k), note];
}

function addEmi(site, r, prod, cfg) {
  /* One order is paid with one card: card offer and No Cost EMI add up only on the same card. */
  const price = r.price;
  Object.assign(r, {emi_discount: 0, emi_note: '', final_how: '', maybe_effective: null, maybe_how: ''});
  if (!price) return;
  const mine = new Set((cfg.my_banks || []).map(alias));
  const ok = b => !mine.size || !b || mine.has(b);
  const base = price - (r.coupon_value || 0);
  let byBank = {};
  for (const [b, d] of Object.entries(r.by_bank || {})) if (ok(b)) byBank[b] = d;
  if (!Object.keys(byBank).length && r.bank_discount) byBank = {'': r.bank_discount};
  const label = b => !b ? 'select cards' : (b.length <= 4 ? b.toUpperCase() : b.replace(/\b\w/g, c => c.toUpperCase()));
  const bestBank = () => Object.entries(byBank).reduce((a, c) => (c[1] > a[1] ? c : a));
  const options = [];
  if (Object.keys(byBank).length) { const [b, d] = bestBank(); options.push([base - d, `card offer (${label(b)})`, d, 0, b]); }
  const [fn, note] = r.no_cost_emi ? emiFn(site, r, prod, cfg) : [null, ''];
  const emiBanks = (r.emi_banks || []).filter(ok);
  if (fn && (emiBanks.length || !(r.emi_banks || []).length)) {
    const e1 = fn(base);
    options.push([base - e1, `No Cost EMI (${emiBanks.map(label).join(', ') || 'select cards'})`, 0, e1, '']);
    for (const [b, d] of Object.entries(byBank)) {
      if (b && emiBanks.includes(b)) { const e2 = fn(base - d); options.push([base - d - e2, `card offer + No Cost EMI on the same ${label(b)} card`, d, e2, b]); }
    }
    const named = Object.keys(byBank).some(b => b && emiBanks.includes(b));
    if (Object.keys(byBank).length && !named && (!emiBanks.length || '' in byBank)) {
      const [b, d] = bestBank();
      const e3 = fn(base - d);
      if (cfg.assume_same_card !== false) options.push([base - d - e3, b ? `card offer + No Cost EMI on one ${label(b)} card` : 'card offer + No Cost EMI on the same card', d, e3, b]);
      else { r.maybe_effective = Math.round(base - d - e3); r.maybe_how = 'if one card has both the card offer and No Cost EMI'; }
    }
  }
  if (!options.length) return;
  const [fin, how, card, emi] = options.reduce((a, c) => (c[0] < a[0] ? c : a));
  r.effective = fin < price ? Math.round(fin) : null;
  r.bank_discount = Math.round(card);
  r.emi_discount = Math.round(emi);
  r.emi_note = emi ? note : '';
  r.emi_calc_note = note;
  r.final_how = how;
  if (r.maybe_effective && r.effective && r.maybe_effective >= r.effective) r.maybe_effective = null;
}

function rankValue(x, cfg) { return (cfg.rank_by_offer && x.effective) ? x.effective : x.price; }

function slabCommission(amount, cfg) {
  for (const [limit, comm] of cfg.commission_slabs || []) {
    if (limit === null || limit === '' || limit === undefined || amount <= parseFloat(limit)) return parseFloat(comm);
  }
  return parseFloat(cfg.default_commission || 0) || 0;
}

function best(prod, latest, cfg) {
  let out = null;
  for (const s of Object.keys(prod.links || {})) {
    const x = latest[prod.id + '|' + s];
    if (x && x.price && x.in_stock !== false && !x.suspect) {
      const v = rankValue(x, cfg);
      if (!out || v < out[0]) out = [v, s, x];
    }
  }
  return out ? [out[1], out[2]] : null;
}

function deal(prod, latest, cfg) {
  const sale = prod.sale_price;
  const commission = (prod.commission !== null && prod.commission !== undefined && prod.commission !== '')
    ? () => parseFloat(prod.commission) : a => slabCommission(a, cfg);
  let b = null;
  for (const s of Object.keys(prod.links || {})) {
    const x = latest[prod.id + '|' + s];
    if (!x || !x.price || x.in_stock === false || x.suspect) continue;
    const eff = x.effective;
    const cardUsed = !!(eff && eff < x.price && ((x.bank_discount || 0) || (x.emi_discount || 0)));
    const pay = (eff && eff < x.price) ? eff : x.price;
    const options = [[x.price, 0, false]];
    if (cardUsed) options.push([pay, commission(pay), true]);
    for (const [buy, comm, used] of options) {
      const cost = buy + comm;
      if (!b || cost < b.cost) b = {site: s, buy: Math.round(buy), commission: Math.round(comm), card: used, cost: Math.round(cost)};
    }
  }
  if (!b) return null;
  if (sale) {
    b.sale = Math.round(sale);
    b.profit = Math.round(sale - b.cost);
    b.margin = Math.round((sale - b.cost) / b.cost * 1000) / 10;
  }
  return b;
}

/* ---------- categories (db.py guess_group) ---------- */
const BRANDS = [['Apple', /apple|iphone|ipad|macbook|airpods|imac|mac mini|apple watch/], ['Samsung', /samsung|galaxy/],
  ['OnePlus', /oneplus|one plus|nord/], ['Realme', /realme|narzo/], ['Xiaomi', /xiaomi|redmi|poco|\bmi\b/],
  ['Vivo', /\bvivo\b|iqoo/], ['Oppo', /\boppo\b/], ['Google', /google|pixel/], ['Motorola', /motorola|moto\b/],
  ['Nothing', /nothing|\bcmf\b/], ['Sony', /sony|playstation|\bps5\b|\bps4\b/], ['Microsoft', /xbox|microsoft|surface/],
  ['Nintendo', /nintendo|switch/], ['HP', /\bhp\b/], ['Dell', /\bdell\b/], ['Lenovo', /lenovo|thinkpad/],
  ['Asus', /\basus\b|\brog\b/], ['Acer', /\bacer\b/], ['MSI', /\bmsi\b/], ['JBL', /\bjbl\b/],
  ['boAt', /\bboat\b/], ['Infinix', /infinix/], ['Tecno', /tecno/], ['Honor', /honor/]];
const CATEGORIES = [['Consoles', /playstation|\bps5\b|\bps4\b|xbox|nintendo|switch/],
  ['Tablets', /ipad|\btab\b|tablet|galaxy tab|\bpad\b/],
  ['Laptops', /macbook|laptop|notebook|thinkpad|vivobook|zenbook|ideapad|inspiron|pavilion|\brog\b|victus|omen|legion|nitro|predator|\btuf\b|aspire|swift|yoga|chromebook|\bloq\b|vostro|latitude|\bxps\b|expertbook|galaxy book|core ultra|core [3579]\b|\bi[3579][- ]\d|ryzen|\brtx\b|\bgtx\b|ssd/],
  ['Accessories', /airpods|buds|earbuds|headphone|earphone|watch|charger|cable|case|cover|speaker|adapter|power ?bank|pencil|keyboard|mouse|band/],
  ['Mobile Phones', /iphone|galaxy [asmz]|\bphone\b|mobile|oneplus|nord|realme|redmi|poco|vivo|oppo|pixel|moto|iqoo|nothing phone|\b5g\b|\d+gb.*\d+gb|\d+\/\d+/]];
function guessGroup(model) {
  const m = (model || '').toLowerCase();
  const b = BRANDS.find(([, rx]) => rx.test(m));
  const c = CATEGORIES.find(([, rx]) => rx.test(m));
  return [c ? c[0] : 'Other', b ? b[0] : 'Other'];
}

const DEFAULTS = {
  hot_minutes: 3, normal_minutes: 15, min_drop_rupees: 100, min_drop_percent: 1, model_cooldown_minutes: 15,
  alert_only_lowest: true, alert_back_in_stock: true, alert_better_offer: true, alert_out_of_stock: false,
  alert_price_rise: false, alert_system: false, gap_default: 8, gap_amazon: 12, gap_flipkart: 12,
  page_timeout_seconds: 45, parallel_sites: 3, paused: false, rank_by_offer: false, assume_same_card: true,
  urgent_on: true, urgent_drop_percent: 15, urgent_alarm: true, my_banks: [],
  default_commission: 1000,
  commission_slabs: [[10000, 350], [15000, 500], [20000, 550], [30000, 800], [40000, 1000], [50000, 1100],
    [70000, 1350], [100000, 1700], [null, 2500]],
  emi_rate_amazon: 17, emi_rate_flipkart: 16, emi_rate_croma: 14.5, emi_rate_reliance: 16, emi_rate_apple: 15, emi_months: 6,
  category_order: ['Mobile Phones', 'Tablets', 'Laptops', 'Accessories', 'Consoles', 'Other'],
};

root.RB = {SITES, NAMES, SELECTORS, Blocked, TempError, num, fromLd, priceFromText, offerLines, discountValue,
  bankNames, parseOffers, deliveryDays, deliveryInfo, noCostMonthly, emiSavingsCap, parse, inr, emiFn, addEmi,
  rankValue, slabCommission, best, deal, guessGroup, DEFAULTS, alias};
})(typeof window !== 'undefined' ? window : globalThis);
