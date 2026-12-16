// One rent roll for this month: every current Lease Desk lease, with Innago payments and Lease Desk
// receipts combined (the same payment in both counts once), Innago's rent next to the lease's rent,
// and who is short. Built fresh on every read, so a receipt made today shows right away.
import { getStore } from '@netlify/blobs';
import { buildBook, tenancyKey, denverToday } from './lease-book.mjs';

const digits = (s) => String(s || '').match(/\d+/g) || [];
const lastTok = (s) => { const w = String(s || '').toLowerCase().match(/[a-z0-9]+/g) || []; return w[w.length - 1] || ''; };
const propKey = (s) => tenancyKey({ property: s, tenant: '' }).replace(/\|$/, '');
const lastNames = (s) => String(s || '').split(/\s+and\s+|,|&/).map(n => lastTok(n)).filter(Boolean);
const money = (n) => Math.round((+n || 0) * 100) / 100;

// Which Lease Desk lease is this Innago unit?
function matchUnit(book, P, U) {
  const num = digits(P.address || P.name)[0] || '';
  const ud = digits(U.name); const unitN = ud[ud.length - 1] || ''; const unitT = lastTok(U.name);
  const lasts = (U.tenants || []).map(t => String(t.last || '').toLowerCase().trim()).filter(Boolean);
  let hits = book.filter(b => { const bd = digits(b.property); if (num && bd[0] !== num) return false; if (unitN && bd.length > 1 && bd[bd.length - 1] !== unitN && bd[0] !== unitN) return false; return true; });
  if (!unitN && unitT && hits.length > 1) { const byTok = hits.filter(b => lastTok(b.property) === unitT); if (byTok.length) hits = byTok; }
  const byName = hits.filter(b => lasts.some(l => String(b.tenant || '').toLowerCase().includes(l)));
  if (byName.length) return byName[0];
  return !lasts.length && hits.length === 1 ? hits[0] : (hits.length === 1 && unitN && digits(hits[0].property).length > 1 ? hits[0] : null);
}

async function receiptsThisMonth(ym) {
  const st = getStore({ name: 'receipts', consistency: 'strong' }); const out = [];
  try {
    const { blobs } = await st.list();
    await Promise.all(blobs.map(async (b) => { const m = await st.getMetadata(b.key).catch(() => null); const d = m && m.metadata;
      if (d && String(d.dateReceived || '').startsWith(ym) && /rent/i.test(d.items || 'rent')) out.push(d); }));
  } catch (e) {}
  return out;
}

// Per-lease rent settings: { autoPaid: true, missed: ['2026-12'] } for tenants who pay you directly
export const rentSettingsStore = () => getStore({ name: 'rent-settings', consistency: 'strong' });
async function rentSettings() { const st = rentSettingsStore(); const out = {}; try { const { blobs } = await st.list(); await Promise.all(blobs.map(async b => { out[b.key] = await st.get(b.key, { type: 'json' }).catch(() => null); })); } catch (e) {} return out; }
const skey = (k) => String(k).replace(/[^a-zA-Z0-9_-]/g, '_');

export async function buildRentRoll(snap) {
  const today = denverToday(); const ym = today.slice(0, 7); const day = +today.slice(8, 10);
  const book = (await buildBook().catch(() => [])).filter(b => b.current);
  const rec = await receiptsThisMonth(ym); const RS = await rentSettings();
  const recorded = new Set(); try { const { blobs } = await getStore('innago').list({ prefix: 'recorded:' }); blobs.forEach(b => recorded.add(b.key.slice(9))); } catch (e) {}
  const rows = new Map(book.map(b => [b.key, { key: b.key, pid: tenancyKey(b), property: b.property, tenant: b.tenant, entity: b.entity || '', rent: money(b.rent), innagoRent: null, payments: [], innago: null }]));
  // Innago: payments and rent per unit, onto the matching lease
  const unmatched = [];
  (snap && snap.accounts || []).forEach(a => (a.properties || []).forEach(P => (P.units || []).forEach(U => {
    if (!(U.tenants || []).length && !U.leaseRent) return;
    const b = matchUnit(book, P, U);
    const ids = (U.tenants || []).map(t => t.uid);
    const pays = (a.payments || []).filter(x => x.y === +ym.slice(0, 4) && x.m === +ym.slice(5, 7) && ((x.tenant && ids.includes(x.tenant)) || x.unit === U.uid));
    const items = pays.flatMap(x => (x.items && x.items.length ? x.items : (x.total ? [{ date: '', amount: x.total, status: '', mode: '' }] : [])))
      .filter(i => !/reject|revers|fail/i.test(i.status || ''));
    if (!b) { if ((U.tenants || []).length) unmatched.push({ acct: a.name, property: P.address || P.name, propertyName: P.name, city: P.city || '', units: (P.units || []).length, unit: U.name, unitUid: U.uid, tenants: U.tenants, rent: U.leaseRent || 0, start: U.leaseStart || '', end: U.leaseEnd || '', deposit: U.deposit || 0, leaseUid: U.leaseUid || '', paid: money(items.reduce((t, i) => t + (+i.amount || 0), 0)) }); return; }
    const r = rows.get(b.key);
    r.innago = { acct: a.name, propertyUid: P.uid, unitUid: U.uid, unit: U.name, tenants: U.tenants, leaseUid: U.leaseUid || (pays.find(x => x.lease) || {}).lease || ((a.payments || []).find(x => x.lease && ((x.tenant && ids.includes(x.tenant)) || x.unit === U.uid)) || {}).lease || '' };
    if (U.leaseRent) r.innagoRent = money(U.leaseRent);
    items.forEach(i => r.payments.push({ date: i.date || '', amount: money(i.amount), source: 'Innago', method: i.mode || '' }));
  })));
  // Lease Desk receipts this month, skipping ones Innago already shows (same amount within 3 days)
  rec.forEach(d => {
    const pk = propKey(d.property); const ln = lastNames(d.tenant);
    const r = [...rows.values()].find(x => propKey(x.property) === pk && (!ln.length || ln.some(l => String(x.tenant).toLowerCase().includes(l))))
      || [...rows.values()].find(x => propKey(x.property) === pk);
    if (!r) return;
    const dup = r.payments.find(p => p.source === 'Innago' && !p.matched && Math.abs(p.amount - money(d.total)) < 1 && (!p.date || Math.abs(Date.parse(p.date) - Date.parse(d.dateReceived)) <= 3 * 86400000));
    if (dup) { dup.matched = true; dup.source = 'Innago + receipt'; return; }
    r.payments.push({ date: d.dateReceived, amount: money(d.total), source: recorded.has(d.id) ? 'Lease Desk receipt, added to Innago' : 'Lease Desk receipt', method: d.method || '', receipt: d.id });
  });
  // Tenants who pay you directly: count the month as paid on the 1st unless it was marked missed
  rows.forEach(r => { const st = RS[skey(r.key)]; if (!st || !st.autoPaid) return; r.autoPaid = true; r.missed = (st.missed || []).includes(ym);
    if (!r.missed && r.rent && !r.payments.length) r.payments.push({ date: ym + '-01', amount: r.rent, source: 'Pays you directly', method: '' }); });
  const list = [...rows.values()].map(r => {
    const paid = money(r.payments.reduce((t, p) => t + p.amount, 0));
    const short = r.rent ? money(Math.max(0, r.rent - paid)) : 0;
    // Late only when Innago tracks this unit (or a receipt was made): a lease Innago doesn't know about can't be judged from here
    const tracked = !!r.innago || r.payments.length > 0 || !!r.autoPaid;
    return { ...r, tracked, payments: r.payments.sort((a, b) => String(a.date).localeCompare(String(b.date))), paid, short, late: tracked && day >= 6 && short > 1,
      mismatch: r.innagoRent != null && r.rent && Math.abs(r.innagoRent - r.rent) >= 1 };
  });
  return { month: ym, day, rows: list, unmatched, receipts: rec.length };
}

// Innago tenants with no Lease Desk lease: add them to Lease Desk (profile + lease, marked "from Innago").
// Each Innago tenancy is added once; if you delete it in Lease Desk it is not added again.
export async function importFromInnago(roll) {
  const imported = getStore({ name: 'imported-leases', consistency: 'strong' }); const marks = getStore('innago'); let n = 0;
  for (const u of (roll && roll.unmatched) || []) {
    const ts = (u.tenants || []).filter(t => t.first || t.last); if (!ts.length) continue;
    const sig = String(u.unitUid || u.property + u.unit).replace(/[^a-zA-Z0-9]/g, '').slice(0, 24) + '-' + ts.map(t => String(t.uid || t.last).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)).join('');
    if (await marks.get('imported:' + sig).catch(() => null)) continue;
    const id = ('inn-' + sig).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
    const nm = (t) => [t.first, t.last].filter(Boolean).join(' ');
    const multi = u.units > 1 && u.unit && !digits(u.unit).includes(digits(u.property)[0] || '#');
    const unitLabel = multi ? (/^\d+$/.test(String(u.unit).trim()) ? 'Unit ' + String(u.unit).trim() : String(u.unit)) : '';
    const rec = { id, tenantName: nm(ts[0]), tenantName2: ts[1] ? nm(ts[1]) : '', tenantEmail: ts[0].email || '', tenantPhone: ts[0].phone || '', tenantEmail2: (ts[1] && ts[1].email) || '', tenantPhone2: (ts[1] && ts[1].phone) || '',
      propertyAddress: u.property, unitLabel, cityZip: u.city || '', rent: u.rent ? String(u.rent) : '', deposit: u.deposit ? String(u.deposit) : '', startDate: u.start || '', endDate: u.end || '', termType: u.end ? 'fixed' : 'mtm',
      platform: 'innago', notes: 'Added from Innago (' + u.acct + ')' + (ts.length > 2 ? '. Also on the lease: ' + ts.slice(2).map(nm).join(', ') : ''), hasPdf: false, uploadedAt: Date.now() };
    await imported.setJSON(id, rec); await marks.setJSON('imported:' + sig, { id, at: Date.now() }); n++;
  }
  return n;
}
