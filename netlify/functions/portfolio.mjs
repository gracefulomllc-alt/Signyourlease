import { getStore } from '@netlify/blobs';

// Per-property facts Lease Desk can't read off a lease: the mortgage, the
// escrow split, what the place is worth, and any note you want to keep on it.
// One blob key per property slug, plus an `index` key listing the slugs so a
// single GET can return the whole portfolio.
//
// GET  ?key=<staff>            -> { items: { slug: record } }
// POST {key, slug, record}     -> save one property (record:null deletes it)
//
// Nothing here is public. Unlike /api/listings there is no unauthenticated
// read path: balances and values are not for the website.
const STAFF_CODES = ['1208', '6040'];
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const okSlug = (v) => /^[a-z0-9][a-z0-9-]{1,60}$/.test(String(v || ''));

// Money and rates arrive as strings from text inputs. Keep them as numbers or
// drop them; a half-parsed "1,850" would quietly amortize wrong.
function num(v, max) {
  if (v === '' || v === null || v === undefined) return null;
  const n = parseFloat(String(v).replace(/[$,\s]/g, ''));
  if (!isFinite(n) || n < 0 || (max != null && n > max)) return null;
  return Math.round(n * 100) / 100;
}
const str = (v, cap) => String(v == null ? '' : v).slice(0, cap);
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');

function clean(r) {
  if (!r || typeof r !== 'object') return null;
  const out = {
    lender: str(r.lender, 80),
    balance: num(r.balance, 50000000),       // as of balanceDate
    balanceDate: isoDate(r.balanceDate),
    rate: num(r.rate, 30),                   // annual %, e.g. 6.375
    payment: num(r.payment, 200000),         // full monthly payment (PITI)
    escrow: num(r.escrow, 200000),           // taxes + insurance portion of it
    extra: num(r.extra, 200000),             // extra principal paid monthly
    value: num(r.value, 50000000),
    valueDate: isoDate(r.valueDate),
    noMortgage: r.noMortgage === true,
    notes: str(r.notes, 1200),
    updatedAt: Date.now(),
  };
  const touched = Object.keys(out).some((k) => k !== 'updatedAt' && out[k] !== null && out[k] !== '' && out[k] !== false);
  return touched ? out : null;
}

export default async (req) => {
  if (req.method === 'OPTIONS') return new Response('', { status: 204, headers: cors });
  const store = getStore({ name: 'portfolio', consistency: 'strong' });
  const url = new URL(req.url);

  if (req.method === 'GET') {
    if (!STAFF_CODES.includes(String(url.searchParams.get('key') || ''))) return json({ error: 'unauthorized' }, 401);
    const index = (await store.get('index', { type: 'json' }).catch(() => null)) || {};
    const slugs = Object.keys(index);
    const items = {};
    // Small portfolio; fetching in parallel keeps this to one round trip.
    await Promise.all(slugs.map(async (s) => {
      const rec = await store.get(s, { type: 'json' }).catch(() => null);
      if (rec) items[s] = rec;
    }));
    return json({ items });
  }

  if (req.method === 'POST') {
    let body; try { body = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
    if (!STAFF_CODES.includes(String(body.key || ''))) return json({ error: 'unauthorized' }, 401);
    const slug = String(body.slug || '');
    if (!okSlug(slug)) return json({ error: 'bad slug' }, 400);

    const rec = clean(body.record);
    const index = (await store.get('index', { type: 'json' }).catch(() => null)) || {};
    if (rec) { await store.setJSON(slug, rec); index[slug] = 1; }
    else { await store.delete(slug).catch(() => {}); delete index[slug]; }
    await store.setJSON('index', index).catch(() => {});

    return json({ ok: true, record: rec });
  }

  return json({ error: 'method not allowed' }, 405);
};

export const config = { path: '/api/portfolio' };
