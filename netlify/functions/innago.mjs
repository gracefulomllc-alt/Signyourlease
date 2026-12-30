// GET  ?key=<staff>              -> last Innago snapshot + this month's combined rent roll
// POST {key, action:'sync'}      -> pull fresh from Innago now
import { isStaff } from '../lib/staff.mjs';
import { getStore } from '@netlify/blobs';
import { runInnagoSync, innagoSnapshot, innagoAccounts, openInvoices, recordPayment, createCharge, createTicket, setTicketStatus } from '../lib/innago.mjs';
import { buildRentRoll, rentSettingsStore, importFromInnago } from '../lib/rentroll.mjs';
import { addNotice } from '../lib/notices.mjs';
const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
import { scopeOf, inGroup } from '../lib/scope.mjs';
// Pueblo-only owner login: cut the Innago copy and the rent roll down to Pueblo
function scoped(key, snapshot, roll) {
  const g = scopeOf(key); if (!g) return { snapshot, roll };
  const isPueblo = (...p) => inGroup(g, ...p);
  const snap = snapshot ? { ...snapshot, accounts: (snapshot.accounts || []).map(a => { const props = (a.properties || []).filter(P => isPueblo(P.address, P.name)); const ids = new Set(props.map(P => P.uid));
    return { ...a, properties: props, payments: (a.payments || []).filter(x => ids.has(x.property)), maintenance: (a.maintenance || []).filter(m => ids.has(m.property) || isPueblo(m.propertyName)) }; }).filter(a => a.properties.length) } : snapshot;
  const r = roll ? { ...roll, rows: (roll.rows || []).filter(x => isPueblo(x.property, x.entity)), unmatched: (roll.unmatched || []).filter(u => isPueblo(u.property)) } : roll;
  return { snapshot: snap, roll: r };
}
const fm = (n) => '$' + Math.round(n).toLocaleString('en-US');
// After a sync: one bell notice per short tenant per month (from the 6th on)
export async function lateNotices(roll) {
  if (!roll || roll.day < 6) return;
  const mon = new Date(roll.month + '-15').toLocaleDateString('en-US', { month: 'long' });
  for (const r of roll.rows.filter(x => x.late)) await addNotice({ kind: 'late', title: 'Rent short: ' + r.tenant, detail: r.property + ' · about ' + fm(r.short) + ' short for ' + mon, link: '#/owner/innago', once: 'late|' + r.pid + '|' + roll.month });
}
export default async (req) => {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    if (!isStaff(url.searchParams.get('key'))) return json({ error: 'unauthorized' }, 401);
    const key = url.searchParams.get('key'); const snapshot0 = await innagoSnapshot();
    const sc = scoped(key, snapshot0, await buildRentRoll(snapshot0).catch(e => ({ error: e.message, rows: [] })));
    const names = scopeOf(key) ? ((sc.snapshot && sc.snapshot.accounts) || []).map(a => a.name) : innagoAccounts().map(a => a.name || 'Innago');
    return json({ snapshot: sc.snapshot, roll: sc.roll, accounts: names, logins: Object.fromEntries(innagoAccounts().filter(a => names.includes(a.name || 'Innago')).map(a => [a.name || 'Innago', a.login || ''])) });
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b; try { b = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (!isStaff(b.key)) return json({ error: 'unauthorized' }, 401);
  if (b.action === 'rent-setting') { // {leaseKey, autoPaid?: bool, missed?: 'YYYY-MM', missedOn?: bool}
    const k = String(b.leaseKey || '').replace(/[^a-zA-Z0-9_-]/g, '_'); if (!k || k.length > 80) return json({ error: 'bad lease' }, 400);
    const st = rentSettingsStore(); const cur = (await st.get(k, { type: 'json' }).catch(() => null)) || { missed: [] };
    if (typeof b.autoPaid === 'boolean') cur.autoPaid = b.autoPaid;
    if (/^\d{4}-\d{2}$/.test(b.missed || '')) { const m = new Set(cur.missed || []); if (b.missedOn) m.add(b.missed); else m.delete(b.missed); cur.missed = [...m].sort().slice(-36); }
    await st.setJSON(k, cur); return json({ ok: true, setting: cur });
  }
  if (b.action === 'open-invoices') {
    if (!b.acct || (!b.leaseUid && !b.tenantUid)) return json({ error: 'Innago doesn\u2019t show a lease or tenant for this unit, so there\u2019s no invoice to put the payment on.' }, 400);
    try { return json({ invoices: await openInvoices(String(b.acct), String(b.leaseUid || ''), String(b.tenantUid || '')) }); } catch (e) { return json({ error: e.message }, 502); }
  }
  if (b.action === 'record-payment') { // only ever called after the owner taps Yes on the confirmation
    const amt = +b.amount; if (!(amt > 0) || !b.invoiceUid || !b.tenantUid || !b.acct) return json({ error: 'missing details' }, 400);
    try { const r = await recordPayment(String(b.acct), String(b.invoiceUid), String(b.tenantUid), amt);
      if (/^r[a-f0-9]{20}$/.test(b.receiptId || '')) await getStore('innago').setJSON('recorded:' + b.receiptId, { at: Date.now(), invoiceUid: b.invoiceUid, amount: amt, paymentUid: r.paymentUid || '' });
      return json({ ok: true, ...r }); } catch (e) { return json({ error: e.message }, 502); }
  }
  // Each of these runs only after the owner taps Yes on a confirmation in Lease Desk
  if (b.action === 'add-charge') {
    const amt = +b.amount; if (!(amt > 0) || !b.acct || !b.tenantUid || !/^\d{4}-\d{2}-\d{2}/.test(b.dueDate || '')) return json({ error: 'missing details' }, 400);
    try { return json({ ok: true, ...(await createCharge(String(b.acct), { tenantUid: String(b.tenantUid), leaseUid: String(b.leaseUid || ''), amount: amt, dueDate: b.dueDate, item: b.item })) }); } catch (e) { return json({ error: e.message }, 502); }
  }
  if (b.action === 'new-ticket') {
    if (!b.acct || !b.propertyUid || !String(b.name || '').trim()) return json({ error: 'missing details' }, 400);
    try {
      const t = { ...b, files: [] };
      if (/^x[a-z0-9]{6,30}$/.test(b.expenseId || '')) { // attach the vendor's bill saved with the expense
        const es = getStore({ name: 'expenses', consistency: 'strong' }); const rec = await es.get(b.expenseId, { type: 'json' }).catch(() => null);
        const bytes = rec && rec.hasFile ? await es.get('file:' + b.expenseId, { type: 'arrayBuffer' }).catch(() => null) : null;
        if (bytes) t.files = [{ fileName: rec.fileName || 'bill', fileContent: Buffer.from(bytes).toString('base64') }];
      }
      const r = await createTicket(String(b.acct), t);
      if (b.resolve && r.maintenanceUid) { try { await setTicketStatus(String(b.acct), r.maintenanceUid, true); r.resolved = true; } catch (e) { r.resolveError = e.message; } }
      return json({ ok: true, ...r, attached: t.files.length });
    } catch (e) { return json({ error: e.message }, 502); }
  }
  if (b.action === 'ticket-status') {
    if (!b.acct || !b.uid) return json({ error: 'missing details' }, 400);
    try { return json(await setTicketStatus(String(b.acct), String(b.uid), !!b.resolved)); } catch (e) { return json({ error: e.message }, 502); }
  }
  if (b.action === 'sync') {
    try { const snapshot = await runInnagoSync(); let roll = await buildRentRoll(snapshot).catch(e => ({ error: e.message, rows: [] }));
      const added = await importFromInnago(roll).catch(() => 0); if (added) { roll = await buildRentRoll(snapshot).catch(e => ({ error: e.message, rows: [] })); roll.added = added; } await lateNotices(roll).catch(() => {}); return json(scoped(b.key, snapshot, roll)); }
    catch (e) { return json({ error: e.message }, 500); }
  }
  return json({ error: 'unknown action' }, 400);
};
export const config = { path: '/api/innago' };
