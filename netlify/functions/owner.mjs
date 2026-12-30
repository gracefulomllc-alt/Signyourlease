// Owner code for the Owner dashboard. Starts as 4214; the owner can change it (numbers or letters, 4+ characters).
// Stored hashed. A correct code also returns a staff key so the dashboard can load the same data staff can.
import { getStore } from '@netlify/blobs';
import { scopeOf } from '../lib/scope.mjs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { staffCodes } from '../lib/staff.mjs';
const DEFAULT_CODE = '4214';
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const norm = (c) => String(c || '').trim().toLowerCase();
const hash = (salt, code) => createHash('sha256').update(salt + ':' + norm(code)).digest('hex');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function matches(store, code) {
  const rec = await store.get('code', { type: 'json' }).catch(() => null);
  if (!rec) return norm(code) === DEFAULT_CODE;
  const a = Buffer.from(hash(rec.salt, code)), b = Buffer.from(rec.hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b; try { b = JSON.parse((await req.text()) || '{}'); } catch (e) { return json({ error: 'bad json' }, 400); }
  const store = getStore({ name: 'owner', consistency: 'strong' });
  // Pueblo-only owner code: opens the owner dashboard with only the Pueblo properties
  if (scopeOf(String(b.code || '').trim())) {
    if (b.action === 'check') return json({ ok: true, staffKey: String(b.code).trim(), scope: scopeOf(String(b.code).trim()) });
    return json({ ok: false, error: 'This code can\u2019t be changed here. Ask Terel.' }, 400);
  }
  if (!(await matches(store, b.code))) { await sleep(600); return json({ ok: false, error: 'wrong code' }, 401); }

  if (b.action === 'check') return json({ ok: true, staffKey: staffCodes().find(c => !scopeOf(c)) || staffCodes()[0] }); // a full-access key, never a group code

  if (b.action === 'change') {
    const next = String(b.newCode || '').trim();
    if (!/^[A-Za-z0-9]{4,20}$/.test(next)) return json({ ok: false, error: 'Use 4 to 20 numbers or letters, no spaces or symbols.' }, 400);
    if (staffCodes().includes(norm(next))) return json({ ok: false, error: 'That is a staff code. Pick a different owner code.' }, 400);
    const salt = randomBytes(12).toString('hex');
    await store.setJSON('code', { salt, hash: hash(salt, next), changedAt: Date.now() });
    return json({ ok: true });
  }
  return json({ error: 'unknown action' }, 400);
};

export const config = { path: '/api/owner' };
