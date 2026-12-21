// Tenant profiles for the owner dashboard: one profile per tenancy (tenant + unit), built from the
// leases Lease Desk knows about, eviction files and receipts, plus what staff add here:
// up-to-date phone/email, hand-logged history (calls, Innago messages, notices they wrote),
// notices made in Lease Desk, and photos/PDFs of what was sent.
//
// GET  ?key=<staff>              -> { profiles: [...] }  each with contact info and full history
// GET  ?key&file=<id>            -> an attached photo or PDF
// POST {key, action, ...}
//   contact  {pid, names?, phones[], emails[], note?}   update contact info (old values go in history)
//   log      {pid, property, tenant, kind, title, detail, date, file?{name,mime,data}}
//   log-del  {id}                                        remove an entry staff added
//   add      {tenant, property, cityZip, phone, email}   a tenant with no lease on file yet
import { getStore } from '@netlify/blobs';
import { scopeOf, scopeList, isPueblo } from '../lib/scope.mjs';
import { isStaff } from '../lib/staff.mjs';
import { buildBook, tenancyKey } from '../lib/lease-book.mjs';
import { ARCHIVE_STORE } from '../lib/archive-lib.mjs';
import { IMPORT_STORE } from '../lib/lease-book.mjs';

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const str = (v, cap) => String(v == null ? '' : v).trim().slice(0, cap);
const iso = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
const okId = (v) => /^[a-z0-9]{6,24}$/.test(String(v || ''));
const okPid = (v) => typeof v === 'string' && v.length > 2 && v.length < 160 && /^[a-z0-9|]+$/.test(v);
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const KINDS = ['notice', 'text', 'email', 'call', 'innago', 'letter', 'visit', 'note', 'contact', 'lease', 'eviction', 'receipt', 'change'];
const MAX_FILE = 4.6e6;

const normA = (s) => String(s || '').toLowerCase().replace(/\btroy\s+ave(nue)?\b\.?/g, 'thunderwolf dr').replace(/\b(east|west|north|south)\b/g, (m) => m[0]).replace(/\b(street|st|avenue|ave|drive|dr|lane|ln|court|ct|circle|cir|road|rd|boulevard|blvd)\b\.?/g, '').replace(/[^a-z0-9]/g, '');
const lastNames = (s) => String(s || '').split(/\s+and\s+|,|&/i).map(n => { const w = n.trim().split(/\s+/); return (w[w.length - 1] || '').toLowerCase().replace(/[^a-z]/g, ''); }).filter(Boolean);
async function getJ(store, key, dflt) { const v = await store.get(key, { type: 'json' }).catch(() => null); return v == null ? dflt : v; }

// one place for a tenancy's money-free history line
const ev = (at, kind, title, detail, extra) => ({ at, kind, title, detail: detail || '', auto: true, ...(extra || {}) });
const tsOf = (d) => { if (!d) return 0; if (typeof d === 'number') return d; const t = Date.parse(d + (String(d).length === 10 ? 'T12:00:00' : '')); return isFinite(t) ? t : 0; };

export default async (req) => {
  const store = getStore({ name: 'tenants', consistency: 'strong' });
  const url = new URL(req.url);

  if (req.method === 'GET') {
    if (!isStaff(url.searchParams.get('key'))) return json({ error: 'unauthorized' }, 401);
    const fid = url.searchParams.get('file');
    if (fid) {
      if (!okId(fid)) return json({ error: 'bad id' }, 400);
      const r = await store.getWithMetadata('file:' + fid, { type: 'arrayBuffer' }).catch(() => null);
      if (!r || !r.data) return json({ error: 'not found' }, 404);
      const m = r.metadata || {};
      return new Response(r.data, { headers: { 'Content-Type': m.mime || 'application/octet-stream', 'Content-Disposition': 'inline; filename="' + String(m.name || 'file').replace(/[^\w. -]/g, '_') + '"', 'Cache-Control': 'private, no-store' } });
    }
    await runMigration(store);
    return json({ profiles: scopeList(url.searchParams.get('key'), await buildProfiles(store), p => [p.property, p.cityZip, p.entity].join(' ')) });
  }

  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b; try { b = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (!isStaff(b.key)) return json({ error: 'unauthorized' }, 401);

  if (b.action === 'contact') {
    if (!okPid(b.pid)) return json({ error: 'bad tenant' }, 400);
    const contacts = await getJ(store, 'contacts', {});
    const before = contacts[b.pid] || { phones: (b.was && b.was.phones) || [], emails: (b.was && b.was.emails) || [] };
    const after = { phones: (Array.isArray(b.phones) ? b.phones : []).slice(0, 4).map(x => str(x, 30)), emails: (Array.isArray(b.emails) ? b.emails : []).slice(0, 4).map(x => str(x, 120)),
      names: (Array.isArray(b.names) ? b.names : []).slice(0, 4).map(x => str(x, 80)), note: str(b.note, 600), updatedAt: Date.now() };
    const changes = [];
    const cmp = (label, a, z) => { const A = (a || []).filter(Boolean).join(', '), Z = (z || []).filter(Boolean).join(', '); if (A !== Z) changes.push(label + ': ' + (A || 'none') + ' → ' + (Z || 'none')); };
    cmp('Phone', before.phones, after.phones); cmp('Email', before.emails, after.emails);
    if (b.names && b.names.length) cmp('Names', before.names && before.names.length ? before.names : (b.was && b.was.names) || [], after.names);
    contacts[b.pid] = after; await store.setJSON('contacts', contacts);
    if (changes.length) {
      const log = await getJ(store, 'log', []);
      log.push({ id: newId(), pid: b.pid, at: Date.now(), kind: 'contact', title: 'Contact info updated', detail: changes.join('\n'), by: str(b.by, 40) });
      await store.setJSON('log', log.slice(-4000));
    }
    return json({ ok: true, changed: changes.length });
  }

  if (b.action === 'log') {
    if (!okPid(b.pid)) return json({ error: 'bad tenant' }, 400);
    const e = { id: newId(), pid: b.pid, at: tsOf(iso(b.date)) || Date.now(), loggedAt: Date.now(), kind: KINDS.includes(b.kind) ? b.kind : 'note',
      title: str(b.title, 140) || 'Note', detail: str(b.detail, 4000), by: str(b.by, 40), property: str(b.property, 160), tenant: str(b.tenant, 160) };
    if (b.file && b.file.data) {
      const bytes = Buffer.from(String(b.file.data), 'base64');
      if (bytes.length > MAX_FILE) return json({ error: 'That file is too big (over 4.5 MB).' }, 413);
      const mime = /^(application\/pdf|image\/(jpeg|png|webp|heic))$/.test(b.file.mime) ? b.file.mime : 'application/octet-stream';
      const fid = newId(); const name = str(b.file.name, 120) || 'attachment';
      await store.set('file:' + fid, bytes, { metadata: { mime, name } });
      e.file = { id: fid, name, mime };
    }
    const log = await getJ(store, 'log', []); log.push(e); await store.setJSON('log', log.slice(-4000));
    return json({ ok: true, entry: e });
  }

  if (b.action === 'log-edit') { // only entries staff added; the rest come from leases, receipts, eviction files
    const log = await getJ(store, 'log', []); const e = log.find(x => x.id === b.id);
    if (!e) return json({ error: 'not found' }, 404);
    if (b.title != null) e.title = str(b.title, 140) || e.title;
    if (b.detail != null) e.detail = str(b.detail, 4000);
    if (KINDS.includes(b.kind)) e.kind = b.kind;
    if (iso(b.date)) { const d = new Date(e.at); const same = !isNaN(d) && d.toISOString().slice(0, 10) === b.date; if (!same) e.at = tsOf(b.date); }
    e.editedAt = Date.now(); await store.setJSON('log', log); return json({ ok: true, entry: e });
  }
  if (b.action === 'edit') { // names, address, current or past
    if (!okPid(b.pid)) return json({ error: 'bad tenant' }, 400);
    const ov = await getJ(store, 'overrides', {});
    const o = { tenant: (Array.isArray(b.names) ? b.names : []).map(x => str(x, 80)).filter(Boolean).slice(0, 4).join(' and '), property: str(b.property, 160), cityZip: str(b.cityZip, 80), status: ['current', 'past'].includes(b.status) ? b.status : '', updatedAt: Date.now() };
    if (!o.tenant || !o.property) return json({ error: 'A tenant needs a name and an address.' }, 400);
    ov[b.pid] = o; await store.setJSON('overrides', ov);
    const contacts = await getJ(store, 'contacts', {}); if (contacts[b.pid]) { contacts[b.pid].names = o.tenant.split(' and '); await store.setJSON('contacts', contacts); }
    return json({ ok: true });
  }
  if (b.action === 'delete') { // the profile only: leases, receipts and eviction files stay
    if (!okPid(b.pid)) return json({ error: 'bad tenant' }, 400);
    const [log, contacts, extra, ov, hidden] = await Promise.all([getJ(store, 'log', []), getJ(store, 'contacts', {}), getJ(store, 'extra', {}), getJ(store, 'overrides', {}), getJ(store, 'hidden', {})]);
    const keep = [];
    for (const e of log) { if (e.pid === b.pid) { if (e.file) await store.delete('file:' + e.file.id).catch(() => {}); } else keep.push(e); }
    delete contacts[b.pid]; delete extra[b.pid]; delete ov[b.pid]; hidden[b.pid] = Date.now();
    await Promise.all([store.setJSON('log', keep), store.setJSON('contacts', contacts), store.setJSON('extra', extra), store.setJSON('overrides', ov), store.setJSON('hidden', hidden)]);
    return json({ ok: true });
  }
  if (b.action === 'log-del') {
    const log = await getJ(store, 'log', []); const i = log.findIndex(x => x.id === b.id);
    if (i < 0) return json({ error: 'not found' }, 404);
    const [gone] = log.splice(i, 1); if (gone.file) await store.delete('file:' + gone.file.id).catch(() => {});
    await store.setJSON('log', log); return json({ ok: true });
  }

  if (b.action === 'add') {
    const tenant = str(b.tenant, 160), property = str(b.property, 160);
    if (!tenant || !property) return json({ error: 'Type the tenant name and the address.' }, 400);
    const pid = tenancyKey({ property, tenant });
    const extra = await getJ(store, 'extra', {}); extra[pid] = { tenant, property, cityZip: str(b.cityZip, 80), addedAt: Date.now() };
    await store.setJSON('extra', extra);
    const hidden = await getJ(store, 'hidden', {}); if (hidden[pid]) { delete hidden[pid]; await store.setJSON('hidden', hidden); }
    if (b.phone || b.email) { const contacts = await getJ(store, 'contacts', {}); contacts[pid] = { phones: [str(b.phone, 30)], emails: [str(b.email, 120)], names: [], updatedAt: Date.now() }; await store.setJSON('contacts', contacts); }
    return json({ ok: true, pid });
  }
  return json({ error: 'unknown action' }, 400);
};

// One-time tenant list from the owner (kept in the TENANTS_MIGRATE setting on Netlify, not in this public code).
// Adds a profile for each unit unless a current lease or profile already covers that address.
async function runMigration(store) {
  let m; try { m = JSON.parse((typeof Netlify !== 'undefined' && Netlify.env && Netlify.env.get('TENANTS_MIGRATE')) || process.env.TENANTS_MIGRATE || 'null'); } catch (e) { return; }
  if (!m || !m.id || !Array.isArray(m.add)) return;
  const done = await getJ(store, 'migrations', {}); if (done[m.id]) return;
  const book = await buildBook().catch(() => []);
  const extra = await getJ(store, 'extra', {}); const contacts = await getJ(store, 'contacts', {});
  const have = new Set(book.filter(i => i.current).map(i => normA(i.property)).concat(Object.values(extra).map(x => normA(x.property))));
  for (const t of m.add) {
    const tenant = str(t.tenant, 160), property = str(t.property, 160); if (!tenant || !property || have.has(normA(property))) continue;
    const pid = tenancyKey({ property, tenant }); extra[pid] = { tenant, property, cityZip: str(t.cityZip, 80), addedAt: Date.now(), source: 'innago' };
    if (t.phone || t.email) contacts[pid] = { phones: [str(t.phone, 30)], emails: [str(t.email, 120)], names: [], updatedAt: Date.now() };
    have.add(normA(property));
  }
  await store.setJSON('extra', extra); await store.setJSON('contacts', contacts);
  done[m.id] = Date.now(); await store.setJSON('migrations', done);
}

async function buildProfiles(store) {
  const [book, contacts, log, extra, ov, hidden] = await Promise.all([buildBook().catch(() => []), getJ(store, 'contacts', {}), getJ(store, 'log', []), getJ(store, 'extra', {}), getJ(store, 'overrides', {}), getJ(store, 'hidden', {})]);
  const P = new Map();
  const get = (pid, base) => { let p = P.get(pid); if (!p) { p = { pid, tenant: '', property: '', cityZip: '', entity: '', current: false, leases: [], cases: [], seedPhones: [], seedEmails: [], history: [], ...base }; P.set(pid, p); } return p; };

  // leases (newest first decides the profile's name and address)
  const archive = getStore({ name: ARCHIVE_STORE, consistency: 'strong' }), imported = getStore({ name: IMPORT_STORE, consistency: 'strong' });
  const sorted = book.slice().sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
  for (const it of sorted) {
    const pid = tenancyKey(it); const p = get(pid, { tenant: it.tenant, property: it.property, cityZip: it.cityZip, entity: it.entity });
    if (it.current) p.current = true;
    p.leases.push({ key: it.key, start: it.startDate, end: it.endDate, rent: it.rent, termType: it.termType, source: it.source, platform: it.platform, current: it.current, hasPdf: it.hasPdf });
    let d = null;
    if (it.key.startsWith('a:')) d = await archive.get(it.key.slice(2), { type: 'json' }).catch(() => null);
    else if (it.key.startsWith('i:')) d = await imported.get(it.key.slice(2), { type: 'json' }).catch(() => null);
    if (d) {
      if (!p.seedPhones.length) p.seedPhones = [d.tenantPhone || '', d.tenantPhone2 || ''];
      if (!p.seedEmails.length) p.seedEmails = [d.tenantEmail || '', d.tenantEmail2 || ''];
    }
    const nice = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ''); return m ? ['January','February','March','April','May','June','July','August','September','October','November','December'][+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1] : '?'; };
    const term = it.termType === 'mtm' ? 'month to month' : nice(it.startDate) + ' to ' + nice(it.endDate);
    if (it.source === 'leasedesk') p.history.push(ev(it.completedAt || tsOf(it.startDate), 'lease', 'Lease signed in Lease Desk', 'Term: ' + term + (it.rent ? ' · Rent $' + it.rent : ''), { link: '#/renewals/' + encodeURIComponent(it.key) }));
    else p.history.push(ev(it.completedAt || tsOf(it.startDate), 'lease', (it.platform === 'rocketlawyer' ? 'Rocket Lawyer lease' : 'Lease') + ' added to Lease Desk', 'Term: ' + term + (it.rent ? ' · Rent $' + it.rent : ''), { link: '#/renewals/' + encodeURIComponent(it.key) }));
    if (it.state && it.state.decision && it.state.updatedAt) p.history.push(ev(it.state.updatedAt, 'lease', 'Renewal decision: ' + ({ renew: 'renew', raise: 'renew with a raise', mtm: 'month to month', end: 'don\'t renew' }[it.state.decision] || it.state.decision), '', { link: '#/renewals/' + encodeURIComponent(it.key) }));
  }
  for (const [pid, x] of Object.entries(extra)) { const p = get(pid, { tenant: x.tenant, property: x.property, cityZip: x.cityZip }); if (!p.leases.length) p.current = true; p.manual = true; }

  // find the profile for an address + names; make one if none fits
  const all = () => Array.from(P.values());
  const match = (property, names, city) => {
    const a = normA(property); const ln = lastNames(names);
    if (!a) return null;
    const same = all().filter(p => { const b = normA(p.property); return b && (a === b || a.startsWith(b) || b.startsWith(a)); });
    const byName = same.filter(p => lastNames(p.tenant).some(n => ln.includes(n)));
    if (byName.length) return byName.find(p => p.current) || byName[0];
    if (!ln.length && same.length) return same.find(p => p.current) || same[0];
    const pid = tenancyKey({ property, tenant: names }); return get(pid, { tenant: names, property, cityZip: city || '' });
  };

  // eviction files
  const cases = getStore({ name: 'cases', consistency: 'strong' });
  for (const bl of (await cases.list().catch(() => ({ blobs: [] }))).blobs) {
    const c = await cases.get(bl.key, { type: 'json' }).catch(() => null); if (!c || !c.tenantName) continue;
    const names = [c.tenantName, c.tenantName2].filter(Boolean).join(' and ');
    const p = match(c.propertyLine || c.street || '', names, c.city ? c.city + ', CO' : '');
    if (!p.leases.length && !p.manual) p.current = p.current || !(c.track && c.track.closed);
    if (!p.seedPhones.some(Boolean) && (c.phone || c.tenantPhone)) p.seedPhones = [c.phone || c.tenantPhone || ''];
    const link = '#/evict/case/' + c.id;
    p.cases.push({ id: c.id, open: !!((c.track && !c.track.closed) || (c.notices || []).some(n => !n.outcome || n.outcome.status === 'open')) }); // a real eviction: steps running or a notice still open
    if (c.createdAt) p.history.push(ev(c.createdAt, 'eviction', 'Eviction file opened', '', { link }));
    for (const n of c.notices || []) {
      const nm = n.kind === 'terminate' ? 'Notice to Terminate (JDF 99B)' : n.kind === 'demand' ? 'Demand for Compliance or Possession (JDF 99A)' : 'Notice';
      if (n.createdAt) p.history.push(ev(n.createdAt, 'notice', nm + ' made', '', { link }));
      const s = n.service || {};
      for (const a of s.attempts || []) if (a.date) p.history.push(ev(tsOf(a.date), 'notice', nm + ': ' + ({ tenant: 'handed to the tenant', household: 'handed to a household member', noanswer: 'delivery tried, no answer', refused: 'delivery refused' }[a.result] || 'delivery attempt'), a.by ? 'By ' + a.by : '', { link }));
      if (s.posted && s.posted.date) p.history.push(ev(tsOf(s.posted.date), 'notice', nm + ': posted on the door', '', { link }));
      if (s.certified && s.certified.date) p.history.push(ev(tsOf(s.certified.date), 'notice', nm + ': sent by certified mail', '', { link }));
      if (n.outcome && n.outcome.status && n.outcome.status !== 'open') p.history.push(ev(tsOf(n.outcome.date) || n.createdAt, 'eviction', 'Outcome: ' + n.outcome.status, '', { link }));
    }
    if (c.track && c.track.closed) p.history.push(ev(tsOf(c.track.closedAt || c.track.closed) || c.updatedAt || 0, 'eviction', 'Eviction closed' + (c.track.reason ? ': ' + c.track.reason : ''), '', { link }));
  }

  // receipts
  const rec = getStore({ name: 'receipts', consistency: 'strong' });
  for (const bl of (await rec.list().catch(() => ({ blobs: [] }))).blobs) {
    const m = ((await rec.getMetadata(bl.key).catch(() => null)) || {}).metadata; if (!m || !m.tenant) continue;
    const p = match(m.property, m.tenant);
    p.history.push(ev(tsOf(m.dateReceived) || m.savedAt, 'receipt', 'Receipt: $' + (Number(m.total) || 0).toFixed(2) + (m.items ? ' for ' + m.items : ''), (m.method ? 'Paid by ' + m.method : '') + (m.balance ? ' · $' + Number(m.balance).toFixed(2) + ' still owed' : ''), { link: '#/receipts/' + m.id }));
  }

  // lease changes (add or remove a person, pets, etc.)
  const add = getStore({ name: 'addenda', consistency: 'strong' });
  const byLease = new Map(); for (const p of P.values()) for (const l of p.leases) byLease.set(l.key, p);
  for (const bl of (await add.list({ prefix: 'a:' }).catch(() => ({ blobs: [] }))).blobs) {
    const ad = await add.get(bl.key, { type: 'json' }).catch(() => null); if (!ad) continue; const p = byLease.get(ad.leaseKey); if (!p) continue;
    const link = '#/addendum/' + ad.id;
    p.history.push(ev(ad.createdAt, 'change', 'Lease change sent to sign: ' + (ad.title || 'change'), '', { link }));
    if (ad.completedAt) p.history.push(ev(ad.completedAt, 'change', 'Lease change signed by everyone: ' + (ad.title || 'change'), '', { link }));
    if (ad.status === 'canceled') p.history.push(ev(ad.canceledAt || ad.createdAt, 'change', 'Lease change canceled: ' + (ad.title || 'change'), '', { link }));
  }

  // what staff logged here (entries whose tenancy is gone still find a home by address)
  for (const e of log) { const p = P.get(e.pid) || match(e.property || '', e.tenant || ''); if (p) p.history.push({ ...e, auto: false }); }

  const out = [];
  for (const p of P.values()) {
    // deleted profiles stay off the list unless a newer lease comes in for them
    if (hidden[p.pid] && !p.leases.some(l => { const it = book.find(x => x.key === l.key); return it && (it.completedAt || 0) > hidden[p.pid]; })) continue;
    const o = ov[p.pid];
    if (o) { p.tenant = o.tenant || p.tenant; p.property = o.property || p.property; p.cityZip = o.cityZip || p.cityZip; if (o.status) { p.current = o.status === 'current'; p.statusSet = o.status; } }
    const c = contacts[p.pid];
    p.phones = c ? c.phones : p.seedPhones; p.emails = c ? c.emails : p.seedEmails; p.note = c ? c.note || '' : '';
    if (c && c.names && c.names.filter(Boolean).length) p.names = c.names;
    p.contactUpdatedAt = c ? c.updatedAt : 0;
    p.history.sort((a, b) => (b.at || 0) - (a.at || 0));
    p.lastAt = p.history.length ? p.history[0].at : 0;
    delete p.seedPhones; delete p.seedEmails;
    out.push(p);
  }
  out.sort((a, b) => (b.current - a.current) || String(a.property).localeCompare(String(b.property), undefined, { numeric: true }));
  return out;
}

export const config = { path: '/api/tenants' };
