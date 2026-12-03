/* Runs inside a shop's product page (in the hidden checker browser) and hands the page's
   price, stock, offer and delivery text back to Rate Board. The app adds the wrapper:
   (EXTRACT)({token, site, sel}) */
async function (p) {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const send = obj => { try { RBX.result(p.token, JSON.stringify(obj)); } catch (e) { /* page left */ } };
  try {
    const txt = e => ((e && (e.innerText || e.textContent)) || '').trim();
    const bodyText = () => (document.body ? document.body.innerText : '');

    if (p.site === 'amazon') {
      // Amazon sometimes shows a "Continue shopping" page before the product
      const btn = [...document.querySelectorAll('button, input[type=submit], a')]
        .find(b => /continue shopping/i.test(b.innerText || b.value || ''));
      if (btn && !window.__rbContinued) {
        window.__rbContinued = true;
        btn.click();
        await wait(6000);   // usually the page reloads and this script runs again on the product page
      }
    }
    window.scrollTo(0, 800);
    await wait(1200);
    if (['croma', 'reliance', 'flipkart'].includes(p.site)) {
      // bank offers load a moment after the page; wait for them (up to 6 s)
      for (let i = 0; i < 12 && !/instant discount|bank offer|no cost emi|super savings/i.test(bodyText()); i++) await wait(500);
      await wait(800);
    }
    let extra = '';
    if (p.site === 'amazon') {
      // open Amazon's offer cards to see which bank each offer is for (best effort)
      for (const box of ['#itembox-InstantBankDiscount', '#itembox-NoCostEmi']) {
        const el = document.querySelector(box + ' .a-declarative') || document.querySelector(box + ' a');
        if (!el) continue;
        try {
          el.click();
          await wait(1500);
          extra += [...document.querySelectorAll('.a-popover-content, [id*="side-sheet"], [role="dialog"]')]
            .filter(e => e.offsetParent !== null).map(e => e.innerText).join('\n').slice(0, 8000) + '\n';
          document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', keyCode: 27, bubbles: true}));
          await wait(400);
        } catch (e) { /* ignore */ }
      }
    }

    const sel = p.sel || {};
    // skip per-unit prices ("₹5,663 / count") and struck-out MRPs when looking for the selling price
    const isUnit = e => {
      if (e.closest('.pricePerUnit, [class*="PerUnit"], [class*="perUnit"], .a-text-price')) return true;
      let n = e;
      const one = t => (t.match(/₹\s?[\d,]+/g) || []).length <= 1 && t.length < 60;
      while (n.parentElement && one(n.parentElement.innerText || '')) n = n.parentElement;
      return /\/\s*(count|unit|item|piece|pc|kg|g|ml|l|100\s*g|100\s*ml)\b/i.test(n.innerText || n.textContent || '');
    };
    const first = (list, priceOnly) => {
      for (const s of list || []) for (const e of document.querySelectorAll(s)) {
        if (priceOnly && isUnit(e)) continue;
        const t = txt(e); if (t) return t;
      }
      return '';
    };
    const all = list => {
      const out = [];
      for (const s of list || []) for (const e of document.querySelectorAll(s)) { const t = txt(e); if (t && !out.includes(t)) out.push(t); }
      return out.join('\n').slice(0, 6000);
    };
    const meta = document.querySelector('meta[property="product:price:amount"], meta[itemprop="price"]');
    const buy = [...document.querySelectorAll('button, a, input[type=submit], [role=button]')].some(b => {
      const t = (b.innerText || b.value || '').trim();
      return /^(add to cart|buy now|add to bag|add|buy|add to basket|pre-?order( now)?)$/i.test(t) && b.offsetParent !== null && !b.disabled;
    });
    send({
      title: document.title || '', url: location.href,
      ld: [...document.querySelectorAll('script[type="application/ld+json"]')].map(s => s.textContent),
      metaPrice: meta ? meta.content : '',
      price: first(sel.price, true), mrp: first(sel.mrp), stock: first(sel.stock),
      offers: (all(sel.offers) + '\n' + extra).trim(), delivery: first(sel.delivery), buy,
      text: bodyText().slice(0, 40000),
    });
  } catch (e) {
    send({error: 'reader failed: ' + e.message});
  }
}
