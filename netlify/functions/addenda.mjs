// Lease addenda: add or remove a person, change rent, add a pet, on a lease that's already signed.
// Each person gets a private signing link. When everyone (and the landlord) has signed, the addendum is complete
// and the lease's current tenants and rent are updated. The original signed lease is never changed.
import { getStore } from '@netlify/blobs';
import { scopeOf, scopeList, isPueblo } from '../lib/scope.mjs';
import { staffCodes } from '../lib/staff.mjs';
import { randomBytes } from 'node:crypto';
import { ARCHIVE_STORE, ID_STORE } from '../lib/archive-lib.mjs';
import { IMPORT_STORE } from '../lib/lease-book.mjs';
import { addNotice } from '../lib/notices.mjs';

// Staff codes come from LEASE_DESK_STAFF_CODES (Netlify settings), see lib/staff.mjs
const STAFF_CODES = { includes: (v) => staffCodes().includes(String(v == null ? '' : v)) };
const STORE = 'addenda';
const DAY = 86400000;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const tok = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; let o = ''; for (const b of randomBytes(14)) o += a[b % a.length]; return o; };
const s = (v, n = 300) => String(v == null ? '' : v).slice(0, n);

function publicView(ad, me) {
  // what one signer sees: the addendum, who has signed (names and dates only), and their own record
  return { id: ad.id, status: ad.status, createdAt: ad.createdAt, base: ad.base, changes: ad.changes, effective: ad.effective, paragraphs: ad.paragraphs, title: ad.title,
    signers: ad.signers.map(x => ({ role: x.role, name: x.name, signedAt: x.signedAt || 0, sigName: x.sig ? x.sig.name : '', sigImage: x.sig ? x.sig.image || '' : '', me: x.token === me.token })),
    me: { role: me.role, name: me.name, phone: me.phone || '', email: me.email || '', intakeDone: !!me.intakeAt, signedAt: me.signedAt || 0 } };
}

async function applyToLease(ad) {
  // record the change on the lease so lists show the current tenants and rent
  const [src, raw] = [ad.leaseKey.slice(0, 1), ad.leaseKey.slice(2)];
  const tenantsNow = ad.base.tenants.filter(n => !(ad.changes.remove || []).includes(n)).concat((ad.changes.add || []).map(p => p.name));
  const rentNow = ad.changes.rent && ad.changes.rent.newRent ? String(ad.changes.rent.newRent) : ad.base.rent;
  const note = { id: ad.id, completedAt: ad.completedAt, effective: ad.effective, summary: ad.title, tenants: tenantsNow, rent: rentNow };
  if (src === 'a') {
    const st = getStore({ name: ARCHIVE_STORE, consistency: 'strong' });
    const r = await st.getWithMetadata(raw, { type: 'json' }).catch(() => null); if (!r) return;
    const d = r.data; d.addenda = (d.addenda || []).filter(x => x.id !== ad.id).concat([note]);
    const meta = { ...(r.metadata || {}), tenant: tenantsNow.join(' and '), rent: rentNow, addenda: d.addenda.length };
    await st.setJSON(raw, d, { metadata: meta });
  } else {
    const st = getStore({ name: IMPORT_STORE, consistency: 'strong' });
    const d = await st.get(raw, { type: 'json' }).catch(() => null); if (!d) return;
    d.tenantName = tenantsNow[0] || d.tenantName; d.tenantName2 = tenantsNow.slice(1).join(' and '); d.rent = rentNow;
    d.addenda = (d.addenda || []).filter(x => x.id !== ad.id).concat([note]);
    await st.setJSON(raw, d);
  }
}

export default async (req) => {
  if (req.method === 'OPTIONS') return new Response('', { status: 204, headers: cors });
  const url = new URL(req.url);
  const store = getStore({ name: STORE, consistency: 'strong' });
  const findByToken = async (t) => {
    if (!/^[a-z0-9]{10,20}$/.test(t || '')) return null;
    const idx = await store.get('t:' + t, { type: 'json' }).catch(() => null); if (!idx) return null;
    const ad = await store.get('a:' + idx.id, { type: 'json' }).catch(() => null); if (!ad) return null;
    const me = ad.signers.find(x => x.token === t); return me ? { ad, me } : null;
  };

  if (req.method === 'GET') {
    const t = url.searchParams.get('t');
    if (t) {
      const f = await findByToken(t); if (!f) return json({ error: 'not found' }, 404);
      if (f.ad.status === 'canceled') return json({ error: 'canceled' }, 410);
      if (!f.me.signedAt && f.me.role !== 'landlord') await addNotice({ kind: 'opened', title: (f.me.name || 'A tenant') + ' opened the lease change link', detail: (f.ad.title || 'Lease change') + (f.ad.property ? ' \u00b7 ' + f.ad.property : '') + ' \u00b7 not signed yet', link: '#/addendum/' + f.ad.id, once: 'addo|' + t });
      return json(publicView(f.ad, f.me));
    }
    if (!STAFF_CODES.includes(url.searchParams.get('key') || '')) return json({ error: 'unauthorized' }, 401);
    const id = url.searchParams.get('id');
    if (id) {
      const ad = await store.get('a:' + id, { type: 'json' }).catch(() => null); if (!ad) return json({ error: 'not found' }, 404);
      const ids = {};
      for (const x of ad.signers) if (x.role === 'new') { const r = await getStore({ name: ID_STORE, consistency: 'strong' }).getWithMetadata('add-' + ad.id + '-' + x.token, { type: 'json' }).catch(() => null);
        if (r && r.metadata && r.metadata.keepUntil > Date.now()) ids[x.token] = { image: r.data.image, keepUntil: r.metadata.keepUntil }; }
      return json({ ...ad, ids });
    }
    const lease = url.searchParams.get('lease');
    const { blobs } = await store.list({ prefix: 'a:' });
    const out = [];
    for (const b of blobs) { const ad = await store.get(b.key, { type: 'json' }).catch(() => null); if (ad && (!lease || ad.leaseKey === lease)) out.push({ id: ad.id, leaseKey: ad.leaseKey, title: ad.title, status: ad.status, createdAt: ad.createdAt, completedAt: ad.completedAt || 0, effective: ad.effective, signed: ad.signers.filter(x => x.signedAt).length, total: ad.signers.length }); }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return json({ items: scopeList(url.searchParams.get('key'), out, i => [i.property, i.propertyAddress, i.title, i.entity].join(' ')) });
  }

  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b; try { b = JSON.parse(await req.text()); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (JSON.stringify(b).length > 7 * 1024 * 1024) return json({ error: 'too large' }, 413);

  // ---- signer actions (by private link)
  if (b.t) {
    const f = await findByToken(b.t); if (!f) return json({ error: 'not found' }, 404);
    const { ad, me } = f;
    if (ad.status !== 'sent') return json({ error: ad.status === 'complete' ? 'already complete' : 'not open for signing' }, 409);
    if (b.action === 'intake') {
      if (me.role !== 'new') return json({ error: 'not needed' }, 400);
      const d = b.data || {};
      if (!s(d.phone) || !s(d.email) || !/^data:image\//.test(d.idImage || '')) return json({ error: 'phone, email, and a photo ID are required' }, 400);
      me.phone = s(d.phone, 40); me.email = s(d.email, 120); me.dob = s(d.dob, 20); me.intakeAt = Date.now();
      await getStore({ name: ID_STORE, consistency: 'strong' }).setJSON('add-' + ad.id + '-' + me.token, { image: d.idImage, name: me.name }, { metadata: { keepUntil: Date.now() + 30 * DAY } });
      await store.setJSON('a:' + ad.id, ad);
      return json({ ok: true });
    }
    if (b.action === 'sign') {
      if (me.signedAt) return json({ error: 'already signed' }, 409);
      if (me.role === 'new' && !me.intakeAt) return json({ error: 'finish the tenant form first' }, 400);
      if (me.role === 'landlord') return json({ error: 'landlord signs in Lease Desk' }, 400);
      const sig = b.sig || {};
      if (!s(sig.name) || !sig.agree) return json({ error: 'name and agreement are required' }, 400);
      me.sig = { name: s(sig.name, 120), image: /^data:image\//.test(sig.image || '') && sig.image.length < 400000 ? sig.image : '', attest: !!sig.attest };
      me.signedAt = Date.now(); me.ua = s(req.headers.get('user-agent'), 200);
      await addNotice({ kind: 'change', title: (me.name || 'A tenant') + ' signed the lease change: ' + (ad.title || 'change'), detail: ad.property || '', link: '#/addendum/' + ad.id, once: 'adds|' + ad.id + '|' + me.token });
      await finishIfDone(ad);
      await store.setJSON('a:' + ad.id, ad);
      return json({ ok: true, status: ad.status });
    }
    return json({ error: 'unknown action' }, 400);
  }

  // ---- staff actions
  if (!STAFF_CODES.includes(String(b.key || ''))) return json({ error: 'unauthorized' }, 401);
  if (b.action === 'save') {
    const a = b.addendum || {};
    if (!/^[ai]:[\w-]+$/.test(a.leaseKey || '')) return json({ error: 'bad lease' }, 400);
    const prev = a.id ? await store.get('a:' + a.id, { type: 'json' }).catch(() => null) : null;
    if (prev && prev.status !== 'draft') return json({ error: 'already sent; cancel it and start a new one' }, 409);
    const id = prev ? prev.id : 'ad' + Date.now().toString(36) + tok().slice(0, 4);
    const ad = { id, leaseKey: a.leaseKey, status: 'draft', createdAt: prev ? prev.createdAt : Date.now(), base: a.base || {}, changes: a.changes || {}, effective: s(a.effective, 10),
      title: s(a.title, 200), paragraphs: (a.paragraphs || []).slice(0, 40).map(p => s(p, 3000)),
      signers: (a.signers || []).slice(0, 8).map(x => ({ role: s(x.role, 10), name: s(x.name, 120), phone: s(x.phone, 40), email: s(x.email, 120), token: tok() })) };
    await store.setJSON('a:' + id, ad);
    return json({ ok: true, id });
  }
  const ad = b.id ? await store.get('a:' + b.id, { type: 'json' }).catch(() => null) : null;
  if (!ad) return json({ error: 'not found' }, 404);
  if (b.action === 'send') {
    if (ad.status !== 'draft') return json({ error: 'already sent' }, 409);
    ad.status = 'sent'; ad.sentAt = Date.now();
    for (const x of ad.signers) await store.setJSON('t:' + x.token, { id: ad.id });
    await store.setJSON('a:' + ad.id, ad);
    return json({ ok: true, addendum: ad });
  }
  if (b.action === 'landlord-sign') {
    if (ad.status !== 'sent') return json({ error: 'not open for signing' }, 409);
    const me = ad.signers.find(x => x.role === 'landlord'); if (!me) return json({ error: 'no landlord line' }, 400);
    const sig = b.sig || {}; if (!s(sig.name)) return json({ error: 'name required' }, 400);
    me.sig = { name: s(sig.name, 120), image: /^data:image\//.test(sig.image || '') && sig.image.length < 400000 ? sig.image : '' }; me.signedAt = Date.now();
    await finishIfDone(ad);
    await store.setJSON('a:' + ad.id, ad);
    return json({ ok: true, status: ad.status });
  }
  if (b.action === 'cancel') {
    if (ad.status === 'complete') return json({ error: 'a completed addendum can\'t be canceled; make a new one instead' }, 409);
    ad.status = 'canceled'; ad.canceledAt = Date.now();
    await store.setJSON('a:' + ad.id, ad);
    for (const x of ad.signers) await store.delete('t:' + x.token).catch(() => {});
    await getStore({ name: ID_STORE, consistency: 'strong' }).delete('add-' + ad.id + '-' + (ad.signers.find(x => x.role === 'new') || {}).token).catch(() => {});
    return json({ ok: true });
  }
  if (b.action === 'delete') {
    if (ad.status === 'complete') return json({ error: 'completed addenda are kept with the lease' }, 409);
    for (const x of ad.signers) await store.delete('t:' + x.token).catch(() => {});
    await store.delete('a:' + ad.id);
    return json({ ok: true });
  }
  return json({ error: 'unknown action' }, 400);

  async function finishIfDone(a) {
    if (a.signers.every(x => x.signedAt)) { a.status = 'complete'; a.completedAt = Date.now(); await applyToLease(a).catch(() => {});
      await addNotice({ kind: 'change', title: 'Lease change signed by everyone: ' + (a.title || 'change'), detail: a.property || '', link: '#/addendum/' + a.id, once: 'addc|' + a.id }); }
  }
};
export const config = { path: '/api/addenda' };
