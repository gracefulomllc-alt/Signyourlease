import { getStore } from '@netlify/blobs';
import { randomBytes } from 'node:crypto';
import { ARCHIVE_STORE, archiveIfComplete } from '../lib/archive-lib.mjs';
import { fixFields } from '../lib/rename.mjs';
import { addNotice } from '../lib/notices.mjs';

const EXPIRY_DAYS = 30;
const MAX_BYTES = 6 * 1024 * 1024; // 6 MB ceiling to keep photos sane

function makeId() {
  // short, url-safe, unambiguous (no 0/O/1/l)
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  const bytes = randomBytes(8);
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export default async (req, context) => {
  if (req.method === 'OPTIONS') {
    return new Response('', { status: 204, headers: cors });
  }

  const store = getStore({ name: 'leases', consistency: 'strong' });

  // ---- SAVE ----
  if (req.method === 'POST') {
    let body;
    try {
      body = await req.text();
    } catch (e) {
      return new Response(JSON.stringify({ error: 'unreadable body' }), { status: 400, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    if (!body || body.length > MAX_BYTES) {
      return new Response(JSON.stringify({ error: 'payload too large or empty' }), { status: 413, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    const id = makeId();
    const expiresAt = Date.now() + EXPIRY_DAYS * 24 * 60 * 60 * 1000;
    try {
      await store.set(id, body, { metadata: { expiresAt } });
    } catch (e) {
      return new Response(JSON.stringify({ error: 'store failed' }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    // Fully signed leases are also kept permanently in the archive (without ID photos / pay stubs)
    try { await archiveIfComplete(getStore({ name: ARCHIVE_STORE, consistency: 'strong' }), JSON.parse(body)); } catch (e) { /* archive is best-effort */ }
    // Owner notifications: the tenant signed, the lease is fully signed
    try {
      const d = JSON.parse(body); const who = [d.tenantName, d.tenantName2].filter(Boolean).join(' and ') || 'The tenant';
      const where = (d.propertyAddress || '') + (d.unitLabel ? ', ' + d.unitLabel : '');
      const ref = String(d.propertyAddress || '') + '|' + String(d.unitLabel || '') + '|' + String(d.tenantName || '') + '|' + String(d.startDate || '');
      if (d.tenantSignerName && d.landlordSignerName) await addNotice({ kind: 'signed', title: 'Lease fully signed: ' + who, detail: where + (d.startDate ? ' \u00b7 starts ' + (() => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.startDate); return m ? ['January','February','March','April','May','June','July','August','September','October','November','December'][+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1] : d.startDate; })() : ''), link: '#/archive', once: 'done|' + ref });
      else if (d.tenantSignerName) await addNotice({ kind: 'signed', title: who + ' signed the lease', detail: where + ' \u00b7 now it needs the landlord\u2019s signature', link: '#/status/' + id, once: 'tenant|' + ref });
    } catch (e) { /* best-effort */ }
    return new Response(JSON.stringify({ id, expiresAt }), { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } });
  }

  // ---- LOAD ----
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const id = url.searchParams.get('id');
    if (!id) {
      return new Response(JSON.stringify({ error: 'missing id' }), { status: 400, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    let entry;
    try {
      entry = await store.getWithMetadata(id, { type: 'text' });
    } catch (e) {
      entry = null;
    }
    if (!entry || entry.data == null) {
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    const expiresAt = entry.metadata && entry.metadata.expiresAt;
    if (expiresAt && Date.now() > expiresAt) {
      try { await store.delete(id); } catch (e) {}
      return new Response(JSON.stringify({ error: 'expired' }), { status: 410, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    let text = entry.data;
    // First time a tenant's signing link is opened (unsigned leases only)
    try { if (url.searchParams.get('who') !== 'staff') { const d0 = JSON.parse(text); if (!d0.tenantSignerName) await addNotice({ kind: 'opened', title: ([d0.tenantName, d0.tenantName2].filter(Boolean).join(' and ') || 'A tenant') + ' opened the lease link', detail: (d0.propertyAddress || '') + (d0.unitLabel ? ', ' + d0.unitLabel : '') + ' \u00b7 not signed yet', link: '', once: 'open|' + id }); } } catch (e) {}
    // Street renamed (Troy Ave -> Thunderwolf Dr): update leases nobody has signed yet. Signed ones stay as signed.
    try {
      const d = JSON.parse(text);
      if (!d.tenantSignerName && !d.landlordSignerName && fixFields(d, ['propertyAddress', 'unitLabel'])) {
        text = JSON.stringify(d);
        await store.set(id, text, { metadata: entry.metadata || {} });
      }
    } catch (e) { /* leave as is */ }
    return new Response(text, { status: 200, headers: { ...cors, 'Content-Type': 'text/plain' } });
  }

  return new Response(JSON.stringify({ error: 'method not allowed' }), { status: 405, headers: { ...cors, 'Content-Type': 'application/json' } });
};

export const config = { path: '/api/lease' };
