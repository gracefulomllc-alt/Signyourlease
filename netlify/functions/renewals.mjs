// Lease renewals: the lease list (signed + uploaded), uploaded leases, each lease's renewal choices, and alert settings.
import { getStore } from '@netlify/blobs';
import { scopeOf, scopeList, isPueblo } from '../lib/scope.mjs';
import { staffCodes } from '../lib/staff.mjs';
import { ARCHIVE_STORE } from '../lib/archive-lib.mjs';
import { buildBook, IMPORT_STORE, RENEW_STORE, getSettings, saveSettings } from '../lib/lease-book.mjs';

// Staff codes come from LEASE_DESK_STAFF_CODES (Netlify settings), see lib/staff.mjs
const STAFF_CODES = { includes: (v) => staffCodes().includes(String(v == null ? '' : v)) };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
const IMPORT_FIELDS = ['tenantName', 'tenantName2', 'tenantPhone', 'tenantEmail', 'tenantPhone2', 'tenantEmail2', 'propertyAddress', 'unitLabel', 'cityZip', 'entity', 'agent',
  'landlordAddr', 'landlordEmail', 'landlordPhone', 'startDate', 'endDate', 'termType', 'rent', 'deposit', 'dueDay', 'lateFee', 'tenancyStart', 'lastIncrease', 'pets', 'occupants', 'fileName', 'notes', 'platform', 'storageUnit', 'storageFee'];
const PLATFORMS = ['rocketlawyer', 'innago', 'paper', 'other', ''];
const clean = (d) => { const o = {}; IMPORT_FIELDS.forEach(k => { if (d[k] != null) o[k] = String(d[k]).slice(0, 400); }); return o; };

// One-time lease terms from the owner's rent roll (kept in the LEASES_MIGRATE setting on Netlify, not in this public code).
// Per unit: a lease signed in Lease Desk is left alone; an uploaded lease for the same tenant gets the rent and dates;
// anything else becomes a new lease record.
async function runLeaseMigration(imported) {
  let m; try { m = JSON.parse((typeof Netlify !== 'undefined' && Netlify.env && Netlify.env.get('LEASES_MIGRATE')) || process.env.LEASES_MIGRATE || 'null'); } catch (e) { return; }
  if (!m || !m.id || !Array.isArray(m.leases)) return;
  const marks = getStore({ name: 'migrations', consistency: 'strong' });
  const done = (await marks.get('leases', { type: 'json' }).catch(() => null)) || {};
  if (done[m.id]) return;
  const nm = (x) => String(x || '').toLowerCase().replace(/\btroy\s+ave(nue)?\b\.?/g, 'thunderwolf dr').replace(/\b(street|st|avenue|ave|drive|dr|lane|ln|court|ct)\b\.?/g, '').replace(/[^a-z0-9]/g, '');
  const last = (x) => { const w = String(x || '').split(/\s+and\s+/i)[0].trim().split(/\s+/); return (w[w.length - 1] || '').toLowerCase(); };
  const book = await buildBook().catch(() => []);
  for (const raw of m.leases) {
    const L = clean(raw); if (!L.tenantName || !L.propertyAddress) continue;
    const prop = nm(L.propertyAddress + ' ' + (L.unitLabel || ''));
    const here = book.filter(i => i.current && nm(i.property) === prop);
    if (here.some(i => i.source === 'leasedesk')) continue;
    const same = here.find(i => i.key.startsWith('i:') && last(i.tenant) === last(L.tenantName));
    const id = same ? same.key.slice(2) : 'innago-' + prop.slice(0, 30);
    const prev = await imported.get(id, { type: 'json' }).catch(() => null);
    await imported.setJSON(id, { ...(prev || {}), ...L, id, hasPdf: !!(prev && prev.hasPdf), uploadedAt: (prev && prev.uploadedAt) || Date.now() });
  }
  done[m.id] = Date.now(); await marks.setJSON('leases', done);
}

export default async (req) => {
  const url = new URL(req.url);
  const imported = getStore({ name: IMPORT_STORE, consistency: 'strong' });
  const renewals = getStore({ name: RENEW_STORE, consistency: 'strong' });
  if (req.method === 'GET') {
    if (!STAFF_CODES.includes(url.searchParams.get('key') || '')) return json({ error: 'unauthorized' }, 401);
    const pdf = url.searchParams.get('pdf');
    if (pdf) {
      const buf = await imported.get('pdf:' + pdf, { type: 'arrayBuffer' }).catch(() => null);
      if (!buf) return json({ error: 'not found' }, 404);
      return new Response(buf, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="lease.pdf"' } });
    }
    await runLeaseMigration(imported);
    const id = url.searchParams.get('id');
    if (id) {
      const [src, raw] = [id.slice(0, 1), id.slice(2)];
      const lease = src === 'a' ? await getStore({ name: ARCHIVE_STORE, consistency: 'strong' }).get(raw, { type: 'json' }).catch(() => null)
        : await imported.get(raw, { type: 'json' }).catch(() => null);
      if (!lease) return json({ error: 'not found' }, 404);
      const state = await renewals.get(id, { type: 'json' }).catch(() => null);
      return json({ key: id, source: src === 'a' ? 'leasedesk' : 'upload', lease, state });
    }
    return json({ items: scopeList(url.searchParams.get('key'), await buildBook(), i => [i.property, i.cityZip, i.entity].join(' ')), settings: await getSettings() });
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b; try { b = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (!STAFF_CODES.includes(String(b.key || ''))) return json({ error: 'unauthorized' }, 401);
  if (b.action === 'import') {
    const d = clean(b.lease || {});
    if (!d.tenantName || !d.propertyAddress) return json({ error: 'tenant and property are required' }, 400);
    const id = b.id && /^[a-z0-9-]{6,40}$/.test(b.id) ? b.id : 'up-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const prev = await imported.get(id, { type: 'json' }).catch(() => null);
    let hasPdf = !!(prev && prev.hasPdf);
    if (b.pdfBase64) { const bytes = Uint8Array.from(atob(b.pdfBase64), c => c.charCodeAt(0)); await imported.set('pdf:' + id, bytes); hasPdf = true; }
    const rec = { ...(prev || {}), ...d, id, hasPdf, uploadedAt: (prev && prev.uploadedAt) || Date.now() };
    await imported.setJSON(id, rec);
    return json({ ok: true, id, key: 'i:' + id });
  }
  if (b.action === 'attach-pdf') { // a signed PDF for a lease already on file; keeps its details as they are
    const id = String(b.id || ''); if (!/^[a-z0-9-]{4,60}$/.test(id)) return json({ error: 'bad id' }, 400);
    const prev = await imported.get(id, { type: 'json' }).catch(() => null);
    if (!prev) return json({ error: 'not found' }, 404);
    if (!b.pdfBase64) return json({ error: 'no file' }, 400);
    const bytes = Uint8Array.from(atob(b.pdfBase64), c => c.charCodeAt(0));
    if (bytes.length > 4.5e6) return json({ error: 'That PDF is over 4.5 MB.' }, 413);
    await imported.set('pdf:' + id, bytes);
    await imported.setJSON(id, { ...prev, hasPdf: true, fileName: String(b.fileName || prev.fileName || '').slice(0, 200), pdfAt: Date.now(), ...(PLATFORMS.includes(b.platform) && b.platform ? { platform: b.platform } : {}) });
    return json({ ok: true, id });
  }
  if (b.action === 'set-contact') { // tenant phone/email typed in at renewal, saved to the uploaded lease
    const id = String(b.id || ''); if (!/^[a-z0-9-]{4,60}$/.test(id)) return json({ error: 'bad' }, 400);
    const prev = await imported.get(id, { type: 'json' }).catch(() => null); if (!prev) return json({ error: 'not found' }, 404);
    const c = {}; ['tenantPhone', 'tenantEmail', 'tenantPhone2', 'tenantEmail2'].forEach(k => { if (b[k] != null) c[k] = String(b[k]).trim().slice(0, 120); });
    await imported.setJSON(id, { ...prev, ...c }); return json({ ok: true });
  }
  if (b.action === 'set-platform') { // where an uploaded lease was made: Rocket Lawyer, Innago, paper, other
    const id = String(b.id || ''); if (!/^[a-z0-9-]{4,60}$/.test(id) || !PLATFORMS.includes(b.platform)) return json({ error: 'bad' }, 400);
    const prev = await imported.get(id, { type: 'json' }).catch(() => null); if (!prev) return json({ error: 'not found' }, 404);
    await imported.setJSON(id, { ...prev, platform: b.platform }); return json({ ok: true });
  }
  if (b.action === 'delete-import') {
    await imported.delete(String(b.id)).catch(() => {}); await imported.delete('pdf:' + b.id).catch(() => {}); await renewals.delete('i:' + b.id).catch(() => {});
    return json({ ok: true });
  }
  if (b.action === 'state') {
    if (!/^[ai]:[\w-]+$/.test(String(b.id || ''))) return json({ error: 'bad id' }, 400);
    const prev = (await renewals.get(b.id, { type: 'json' }).catch(() => null)) || {};
    const next = { ...prev, ...(b.state || {}), alerts: prev.alerts || {}, updatedAt: Date.now() }; // the server owns which alerts were sent
    await renewals.setJSON(b.id, next);
    return json({ ok: true, state: next });
  }
  if (b.action === 'settings') return json({ ok: true, settings: await saveSettings({ on: !!(b.settings || {}).on, to: String((b.settings || {}).to || '').slice(0, 300) }) });
  return json({ error: 'unknown action' }, 400);
};
export const config = { path: '/api/renewals' };
