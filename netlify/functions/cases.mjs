import { getStore } from '@netlify/blobs';
import { scopeOf, scopeList, isPueblo } from '../lib/scope.mjs';
import { staffCodes } from '../lib/staff.mjs';
import { randomBytes } from 'node:crypto';
import { fixFields } from '../lib/rename.mjs';

// Tenant files for the eviction toolkit: notices, service logs, late-payment history.
// Staff only. Kept until deleted.
// Staff codes come from LEASE_DESK_STAFF_CODES (Netlify settings), see lib/staff.mjs
const STAFF_CODES = { includes: (v) => staffCodes().includes(String(v == null ? '' : v)) };
const MAX_BYTES = 512 * 1024;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function makeId() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (const b of randomBytes(10)) out += alphabet[b % alphabet.length];
  return out;
}

// Eviction notices are kept for 30 days after they are made, then deleted for good.
// The tenant file itself (name, address, rent) stays so it can be reused.
const NOTICE_DAYS = 30;
function purgeOld(c) {
  if (!c || !Array.isArray(c.notices)) return false;
  const cutoff = Date.now() - NOTICE_DAYS * 86400000;
  const keep = c.notices.filter(n => (n.createdAt || c.createdAt || Date.now()) >= cutoff);
  if (keep.length === c.notices.length) return false;
  c.notices = keep; return true;
}

export default async (req) => {
  if (req.method === 'OPTIONS') return new Response('', { status: 204, headers: cors });
  const store = getStore({ name: 'cases', consistency: 'strong' });
  const url = new URL(req.url);

  if (req.method === 'GET') {
    if (!STAFF_CODES.includes(String(url.searchParams.get('key') || ''))) return json({ error: 'unauthorized' }, 401);
    const id = url.searchParams.get('id');
    if (id) {
      const c = await store.get(id, { type: 'json' }).catch(() => null);
      if (c && (fixFields(c, ['propertyLine', 'notes']) | purgeOld(c))) await store.setJSON(id, c).catch(() => {});
      return c ? json(c) : json({ error: 'not found' }, 404);
    }
    const { blobs } = await store.list();
    const items = [];
    for (const b of blobs) {
      const c = await store.get(b.key, { type: 'json' }).catch(() => null);
      if (c && (fixFields(c, ['propertyLine', 'notes']) | purgeOld(c))) await store.setJSON(b.key, c).catch(() => {});
      if (c) items.push(c);
    }
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return json({ items: scopeList(url.searchParams.get('key'), items, c => [c.propertyLine, c.street, c.city, c.entity].join(' ')) });
  }

  if (req.method === 'POST') {
    const text = await req.text();
    if (!text || text.length > MAX_BYTES) return json({ error: 'empty or too large' }, 413);
    let body;
    try { body = JSON.parse(text); } catch (e) { return json({ error: 'bad json' }, 400); }
    if (!STAFF_CODES.includes(String(body.key || ''))) return json({ error: 'unauthorized' }, 401);

    if (body.action === 'save') {
      const c = body.case;
      if (!c || typeof c !== 'object' || !String(c.tenantName || '').trim()) return json({ error: 'tenant name required' }, 400);
      const id = c.id && /^[a-z0-9]{6,24}$/.test(c.id) ? c.id : makeId();
      const saved = { ...c, id, updatedAt: Date.now(), createdAt: c.createdAt || Date.now() };
      if (Array.isArray(saved.notices)) saved.notices = saved.notices.map(n => ({ ...n, createdAt: n.createdAt || Date.now() }));
      purgeOld(saved);
      // keep the server's record of reminder emails already sent (the browser copy may be older)
      if (saved.track && typeof saved.track === 'object') {
        const prev = await store.get(id, { type: 'json' }).catch(() => null);
        const prevSent = prev && prev.track && prev.track.reminders && prev.track.reminders.sent;
        if (prevSent) { saved.track.reminders = saved.track.reminders || {}; saved.track.reminders.sent = { ...prevSent, ...(saved.track.reminders.sent || {}) }; }
      }
      // keep what servers logged from their phones (Server mode) even if this browser copy is older
      const prevC = await store.get(id, { type: 'json' }).catch(() => null);
      if (prevC) {
        (prevC.notices || []).forEach(pn => { const sn = (saved.notices || []).find(x => x.id === pn.id); if (!sn || !pn.service) return;
          sn.service = sn.service || {}; const have = new Set((sn.service.attempts || []).map(a => a.loggedAt || (a.date + a.result)));
          (pn.service.attempts || []).filter(a => a.loggedAt && !have.has(a.loggedAt)).forEach(a => { (sn.service.attempts = sn.service.attempts || []).push(a); });
          if (pn.service.posted && pn.service.posted.by && !(sn.service.posted && sn.service.posted.date)) sn.service.posted = pn.service.posted; });
        if (prevC.track && saved.track && prevC.track.serveLog) {
          const have = new Set((saved.track.serveLog || []).map(a => a.loggedAt)); saved.track.serveLog = (saved.track.serveLog || []).concat(prevC.track.serveLog.filter(a => !have.has(a.loggedAt)));
          const pf = prevC.track.f || {}; saved.track.f = saved.track.f || {};
          if (pf.servedOnISO && !saved.track.f.servedOnISO) ['servedOnISO', 'servedHow', 'serverName', 'servedResult'].forEach(k => { if (pf[k]) saved.track.f[k] = pf[k]; });
        }
      }
      await store.setJSON(id, saved);
      return json({ ok: true, case: saved });
    }
    if (body.action === 'delete') {
      if (!body.id) return json({ error: 'missing id' }, 400);
      await store.delete(String(body.id)).catch(() => {});
      return json({ ok: true });
    }
    return json({ error: 'unknown action' }, 400);
  }

  return json({ error: 'method not allowed' }, 405);
};

export const config = { path: '/api/cases' };
