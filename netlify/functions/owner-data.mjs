// Owner records: properties added or removed, the paperwork facts for each property
// (record owner, who signs, insurance, taxes), each LLC's upkeep, and the owner's own reminders.
//
// GET  ?key=<staff>        -> { props, recs, llcs, todos, marks }
// GET  ?props=1            -> { added, removed }  (no key: just the property list, which the
//                              tenant forms already show; no owner details)
// GET  ?key&doc=<id>       -> the saved file itself (a property's or LLC's papers)
// POST {key, action, ...}  -> see below
import { getStore } from '@netlify/blobs';
import { scopeOf, scopeList, isPueblo, inGroup } from '../lib/scope.mjs';
import { isStaff } from '../lib/staff.mjs';

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const str = (v, cap) => String(v == null ? '' : v).trim().slice(0, cap);
const iso = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
const okSlug = (v) => /^[a-z0-9][a-z0-9-]{1,60}$/.test(String(v || ''));
const okId = (v) => /^[a-z0-9-]{4,40}$/.test(String(v || ''));
const money = (v) => { if (v === '' || v == null) return ''; const n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isFinite(n) && n >= 0 && n < 1e8 ? Math.round(n * 100) / 100 : ''; };
const slugOf = (p) => (p.street + ' ' + (p.unit || '')).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

// people who can get reminders; the starting list lives in the OWNER_PEOPLE setting on Netlify (not in this public code)
export async function ownerPeople(store) {
  const saved = await store.get('people', { type: 'json' }).catch(() => null);
  if (Array.isArray(saved)) return saved;
  const env = (typeof Netlify !== 'undefined' && Netlify.env && Netlify.env.get('OWNER_PEOPLE')) || process.env.OWNER_PEOPLE || '';
  try { const l = JSON.parse(env); return Array.isArray(l) ? l.map(x => ({ id: String(x.id || ''), name: String(x.name || ''), phone: String(x.phone || ''), email: String(x.email || '') })) : []; } catch (e) { return []; }
}
async function getJ(store, key, dflt) { const v = await store.get(key, { type: 'json' }).catch(() => null); return v == null ? dflt : v; }

function cleanProp(p) {
  const out = { street: str(p.street, 80), unit: str(p.unit, 30), cityZip: str(p.cityZip, 60), entity: str(p.entity, 80) };
  if (p.home) out.home = true; // owner-occupied home: tracked for its loan, taxes and insurance, never offered for leases
  if (!out.street || !out.cityZip) return null;
  return out;
}
function cleanRec(r) {
  return {
    recordOwner: str(r.recordOwner, 100),   // name on the deed (county records)
    agent: str(r.agent, 100),               // managing agent, if any
    signer: str(r.signer, 100),             // person who signs leases and notices
    county: str(r.county, 40),
    parcel: str(r.parcel, 40),
    insCarrier: str(r.insCarrier, 80),
    insPolicy: str(r.insPolicy, 60),
    insRenews: iso(r.insRenews),
    insPremium: money(r.insPremium),
    taxPaidVia: ['escrow', 'self', ''].includes(r.taxPaidVia) ? r.taxPaidVia : '',
    hoa: str(r.hoa, 100),
    hoaDue: money(r.hoaDue),
    notes: str(r.notes, 1500),
    beds: ['0', '1', '2', '3', '4', '5'].includes(String(r.beds)) ? String(r.beds) : '',
    utilities: ['tenant', 'owner', 'mixed', ''].includes(r.utilities) ? r.utilities : '',
    unitBeds: Object.fromEntries(Object.entries(r.unitBeds && typeof r.unitBeds === 'object' ? r.unitBeds : {}).filter(([k, v]) => okSlug(k) && ['0', '1', '2', '3', '4', '5'].includes(String(v))).slice(0, 60).map(([k, v]) => [k, String(v)])),
    updatedAt: Date.now(),
  };
}
function cleanLlc(r) {
  const m = parseInt(r.reportMonth, 10);
  return {
    sosId: str(r.sosId, 30),
    reportMonth: m >= 1 && m <= 12 ? m : '',  // month the LLC was formed = its periodic report month
    agent: str(r.agent, 100),               // registered agent
    members: str(r.members, 200),
    bank: str(r.bank, 80),
    notes: str(r.notes, 1000),
    updatedAt: Date.now(),
  };
}
function cleanTodo(t) {
  const out = { id: okId(t.id) ? t.id : Math.random().toString(36).slice(2, 10), title: str(t.title, 140), due: iso(t.due), repeat: ['none', 'monthly', 'quarterly', 'yearly'].includes(t.repeat) ? t.repeat : 'none', to: (Array.isArray(t.to) ? t.to : []).filter(x => /^[a-z0-9-]{2,20}$/.test(x)).slice(0, 6), how: ['text', 'email', 'both'].includes(t.how) ? t.how : 'text', sentFor: iso(t.sentFor), prop: okSlug(t.prop) ? t.prop : '', done: !!t.done, doneAt: iso(t.doneAt), createdAt: Number(t.createdAt) || Date.now() };
  return out.title && out.due ? out : null;
}

export default async (req) => {
  const store = getStore({ name: 'ownerdata', consistency: 'strong' });
  const url = new URL(req.url);
  if (req.method === 'GET') {
    if (url.searchParams.get('props')) return json(await getJ(store, 'props', { added: [], removed: [] }));
    if (!isStaff(url.searchParams.get('key'))) return json({ error: 'unauthorized' }, 401);
    const docId = url.searchParams.get('doc');
    if (docId) {
      if (!okId(docId)) return json({ error: 'bad id' }, 400);
      const docs = await getJ(store, 'docs', {}); let meta = null;
      for (const sc of Object.keys(docs)) { const m = (docs[sc] || []).find(x => x.id === docId); if (m) { meta = m; break; } }
      const bytes = await store.get('file:' + docId, { type: 'arrayBuffer' }).catch(() => null);
      if (!meta || !bytes) return json({ error: 'not found' }, 404);
      return new Response(bytes, { headers: { 'Content-Type': meta.mime || 'application/octet-stream', 'Content-Disposition': 'inline; filename="' + String(meta.name || 'document').replace(/[^\w. -]/g, '_') + '"', 'Cache-Control': 'private, no-store' } });
    }
    const [props, recs, llcs, todos, marks, docs] = await Promise.all([getJ(store, 'props', { added: [], removed: [] }), getJ(store, 'recs', {}), getJ(store, 'llcs', {}), getJ(store, 'todos', []), getJ(store, 'marks', {}), getJ(store, 'docs', {})]);
    const grp = scopeOf(url.searchParams.get('key'));
    if (grp) { // group owner login (TLDR, Graceful, Bregitta & Eddie)
      const isPueblo = (...p) => inGroup(grp, ...p);
      const keep = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => isPueblo(k)));
      return json({ props: { added: (props.added || []).filter(p => isPueblo(p.street, p.entity)), removed: props.removed || [] }, recs: keep(recs), llcs: Object.fromEntries(Object.entries(llcs || {}).filter(([k]) => grp === 'be' ? !/tldr/i.test(k) : grp === 'pueblo' ? /tldr/i.test(k) : true)),
        todos: (todos || []).filter(t => isPueblo(JSON.stringify(t))), marks: keep(marks), docs: keep(docs), people: await ownerPeople(store), scope: grp });
    }
    return json({ props, recs, llcs, todos, marks, docs, people: await ownerPeople(store) });
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const raw = await req.text();
  if (raw.length > 6200000) return json({ error: 'That file is too big. Use a PDF or photo under 4 MB.' }, 413);
  let b; try { b = JSON.parse(raw || '{}'); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (!isStaff(b.key)) return json({ error: 'unauthorized' }, 401);

  if (b.action === 'prop-add') {
    const p = cleanProp(b.prop || {}); if (!p) return json({ error: 'Street and city are required.' }, 400);
    const props = await getJ(store, 'props', { added: [], removed: [] }); const s = slugOf(p);
    props.removed = props.removed.filter(x => x !== s);
    if (!props.added.some(x => slugOf(x) === s)) props.added.push(p);
    await store.setJSON('props', props); return json({ ok: true, slug: s, props });
  }
  if (b.action === 'prop-remove' || b.action === 'prop-restore') {
    const s = String(b.slug || ''); if (!okSlug(s)) return json({ error: 'bad slug' }, 400);
    const props = await getJ(store, 'props', { added: [], removed: [] });
    if (b.action === 'prop-remove') {
      const wasAdded = props.added.some(x => slugOf(x) === s);
      props.added = props.added.filter(x => slugOf(x) !== s);
      if (!wasAdded && !props.removed.includes(s)) props.removed.push(s);
    } else props.removed = props.removed.filter(x => x !== s);
    await store.setJSON('props', props); return json({ ok: true, props });
  }
  if (b.action === 'rec') {
    const s = String(b.slug || ''); if (!okSlug(s)) return json({ error: 'bad slug' }, 400);
    const recs = await getJ(store, 'recs', {}); recs[s] = cleanRec(b.rec || {});
    await store.setJSON('recs', recs); return json({ ok: true, rec: recs[s] });
  }
  if (b.action === 'llc') {
    const name = str(b.name, 80); if (!name) return json({ error: 'name' }, 400);
    const llcs = await getJ(store, 'llcs', {}); llcs[name] = cleanLlc(b.llc || {});
    await store.setJSON('llcs', llcs); return json({ ok: true, llc: llcs[name] });
  }
  if (b.action === 'people-save') { // who reminders go to: name, cell phone, email
    const list = (Array.isArray(b.people) ? b.people : []).slice(0, 8).map(x => ({ id: /^[a-z0-9-]{2,20}$/.test(x.id) ? x.id : str(x.name, 20).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || Math.random().toString(36).slice(2, 8),
      name: str(x.name, 40), phone: str(x.phone, 20).replace(/[^\d+]/g, ''), email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(str(x.email, 120)) ? str(x.email, 120) : '' })).filter(x => x.name);
    await store.setJSON('people', list); return json({ ok: true, people: list });
  }
  if (b.action === 'todo-save') {
    const t = cleanTodo(b.todo || {}); if (!t) return json({ error: 'A reminder needs what and when.' }, 400);
    const todos = await getJ(store, 'todos', []); const i = todos.findIndex(x => x.id === t.id);
    if (i >= 0) todos[i] = { ...todos[i], ...t }; else todos.push(t);
    await store.setJSON('todos', todos.slice(-500)); return json({ ok: true, todo: t });
  }
  if (b.action === 'todo-delete') {
    const todos = await getJ(store, 'todos', []);
    await store.setJSON('todos', todos.filter(x => x.id !== b.id)); return json({ ok: true });
  }
  if (b.action === 'mark') { // a built-in deadline marked done (or undone) for one cycle, e.g. "tax-h1-2027-<slug>"
    const id = str(b.id, 120); if (!/^[a-z0-9:-]+$/.test(id)) return json({ error: 'bad id' }, 400);
    const marks = await getJ(store, 'marks', {});
    if (b.done) marks[id] = new Date().toISOString().slice(0, 10); else delete marks[id];
    await store.setJSON('marks', marks); return json({ ok: true });
  }
  if (b.action === 'doc-add') { // a property's or LLC's papers: deed, insurance, mortgage statement, tax bill, Secretary of State record
    const scope = str(b.scope, 90); if (!/^[pl]:[a-z0-9-]{2,80}$/.test(scope)) return json({ error: 'bad scope' }, 400);
    const mime = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(b.mime) ? b.mime : '';
    if (!mime) return json({ error: 'Use a PDF or a photo.' }, 400);
    let bytes; try { bytes = Buffer.from(String(b.data || ''), 'base64'); } catch (e) { return json({ error: 'bad file' }, 400); }
    if (!bytes.length || bytes.length > 4.6e6) return json({ error: 'That file is too big. Use a PDF or photo under 4 MB.' }, 413);
    const id = Math.random().toString(36).slice(2, 12);
    await store.set('file:' + id, bytes);
    const docs = await getJ(store, 'docs', {});
    docs[scope] = (docs[scope] || []).concat({ id, name: str(b.name, 120) || 'document', mime, size: bytes.length, kind: str(b.kind, 60), at: Date.now() }).slice(-120);
    await store.setJSON('docs', docs); return json({ ok: true, id, docs: docs[scope] });
  }
  if (b.action === 'doc-cover') { // the property's main photo
    const docs = await getJ(store, 'docs', {}); let hit = false;
    for (const sc of Object.keys(docs)) for (const d of docs[sc] || []) { if (d.kind === 'Photo' && (sc === b.scope || (docs[sc] || []).some(x => x.id === b.id))) { if (d.id === b.id) { d.cover = true; hit = true; } else delete d.cover; } }
    if (!hit) return json({ error: 'not found' }, 404);
    await store.setJSON('docs', docs); return json({ ok: true, docs });
  }
  if (b.action === 'doc-delete') {
    const scope = str(b.scope, 90); const id = String(b.id || ''); if (!okId(id)) return json({ error: 'bad id' }, 400);
    const docs = await getJ(store, 'docs', {});
    for (const sc of Object.keys(docs)) if ((docs[sc] || []).some(x => x.id === id)) docs[sc] = docs[sc].filter(x => x.id !== id); // a unit's paper shown on its grouped property
    docs[scope] = (docs[scope] || []).filter(x => x.id !== id);
    await store.setJSON('docs', docs); await store.delete('file:' + id).catch(() => {});
    return json({ ok: true, docs: docs[scope] });
  }
  return json({ error: 'unknown action' }, 400);
};

export const config = { path: '/api/ownerdata' };
