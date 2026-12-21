// Server mode: the people who deliver eviction papers (Josh, Garrett) see only what's waiting to be served,
// walk through it step by step, and log each try with photos and their signature.
// Each server has their own code in the SERVER_CODES env var: {"Josh":"1234","Garrett":"5678"} (never in code).
// GET  ?key                       -> { name, jobs:[...] }
// GET  ?key&photo=<id>            -> a saved photo or signature (servers and staff)
// POST {key, action:'log', id, kind:'notice'|'court', result, date, time, who, note, photos:[dataUrl], signature:dataUrl}
import { getStore } from '@netlify/blobs';
import { scopeOf, scopeList, isPueblo } from '../lib/scope.mjs';
import { isStaff } from '../lib/staff.mjs';
import { addNotice } from '../lib/notices.mjs';

const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
export function serverCodes() { try { const o = JSON.parse(process.env.SERVER_CODES || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } }
export function serverName(code) { const c = String(code || ''); if (!c) return ''; const hit = Object.entries(serverCodes()).find(([, v]) => String(v) === c); return hit ? hit[0] : ''; }
// People who serve papers, picked by name inside the staff side
export const SERVER_NAMES = ['Terel', 'Josh', 'Garrett', 'Eddie'];
const pickName = (v) => SERVER_NAMES.find(n => n.toLowerCase() === String(v || '').toLowerCase()) || '';
const S = (v, n) => String(v == null ? '' : v).slice(0, n);
const denverToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(new Date());
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// Same rule as the app: delivered by hand, or posted after `need` failed tries on different days
function noticeStatus(c, n) {
  const s = n.service || {}; const at = s.attempts || []; const need = c.victimNotified ? 3 : 2;
  const delivered = at.find(a => a.result === 'tenant' || a.result === 'household');
  const failedDays = new Set(at.filter(a => a.result === 'noanswer' || a.result === 'refused').map(a => a.date)).size;
  const done = !!delivered || !!(s.posted && s.posted.date && failedDays >= need);
  return { done, need, failedDays, mayPost: failedDays >= need, attempts: at };
}
function names(c) { return [c.tenantName, c.tenantName2].filter(Boolean); }

function jobsFrom(cases) {
  const jobs = [];
  for (const c of cases) {
    const t = c.track && !c.track.closed ? c.track : null; const f = (t && t.f) || {};
    // Court papers: filed (court date known) and not served yet
    if (t && f.returnISO && !f.servedOnISO && !(t.checks && t.checks.serve && t.checks.serve.served)) {
      const log = (t.serveLog || []);
      const failedDays = new Set(log.filter(a => a.result === 'noanswer' || a.result === 'refused').map(a => a.date)).size;
      jobs.push({ id: c.id, kind: 'court', tenants: names(c), address: c.propertyLine || '', city: [c.city, c.zip].filter(Boolean).join(' '),
        serveBy: addDays(f.returnISO, -7), courtDate: f.returnISO, courtTime: f.returnTime || '', caseNumber: f.caseNumber || '',
        attempts: log.map(a => ({ date: a.date, time: a.time, result: a.result, by: a.by })), failedDays, need: 2, mayPost: failedDays >= 2 });
      continue;
    }
    if (t && t.noticeId) { // a case is running: serve its notice if it isn't served yet
      const n = (c.notices || []).find(x => x.id === t.noticeId); if (!n) continue;
      const st = noticeStatus(c, n); if (st.done) continue;
      jobs.push({ id: c.id, nid: n.id, kind: 'notice', noticeName: n.title || (n.kind === 'terminate' ? 'Notice to end the tenancy' : 'Demand for Compliance or Possession'), tenants: names(c), address: c.propertyLine || '', city: [c.city, c.zip].filter(Boolean).join(' '),
        days: n.days || 10, victim: !!c.victimNotified, attempts: st.attempts.map(a => ({ date: a.date, time: a.time, result: a.result, by: a.by })), failedDays: st.failedDays, need: st.need, mayPost: st.mayPost });
      continue;
    }
    // No case running yet: the newest open notice still waiting to be delivered
    const open = (c.notices || []).filter(n => !n.outcome || n.outcome.status === 'open');
    const n = open[open.length - 1]; if (!n) continue;
    const st = noticeStatus(c, n); if (st.done) continue;
    jobs.push({ id: c.id, nid: n.id, kind: 'notice', noticeName: n.title || 'Eviction notice', tenants: names(c), address: c.propertyLine || '', city: [c.city, c.zip].filter(Boolean).join(' '),
      days: n.days || 10, victim: !!c.victimNotified, attempts: st.attempts.map(a => ({ date: a.date, time: a.time, result: a.result, by: a.by })), failedDays: st.failedDays, need: st.need, mayPost: st.mayPost });
  }
  jobs.sort((a, b) => (a.kind === 'court' ? 0 : 1) - (b.kind === 'court' ? 0 : 1) || String(a.serveBy || '9').localeCompare(String(b.serveBy || '9')));
  return jobs;
}

export default async (req) => {
  const url = new URL(req.url); const cases = getStore({ name: 'cases', consistency: 'strong' }); const photos = getStore({ name: 'serve-photos', consistency: 'strong' });
  if (req.method === 'GET') {
    const key = url.searchParams.get('key'); const who = serverName(key); const staff = isStaff(key);
    if (!who && !staff) return json({ error: 'unauthorized' }, 401);
    const pid = url.searchParams.get('photo');
    if (pid) {
      if (!/^p[a-z0-9]{8,30}$/.test(pid)) return json({ error: 'bad id' }, 400);
      const b = await photos.get(pid, { type: 'arrayBuffer' }).catch(() => null); const m = await photos.getMetadata(pid).catch(() => null);
      if (!b) return json({ error: 'not found' }, 404);
      return new Response(b, { headers: { 'Content-Type': (m && m.metadata && m.metadata.type) || 'image/jpeg', 'Cache-Control': 'private, max-age=3600' } });
    }
    const { blobs } = await cases.list(); const all = [];
    for (const b of blobs) { const c = await cases.get(b.key, { type: 'json' }).catch(() => null); if (c) all.push(c); }
    return json({ name: who || pickName(url.searchParams.get('as')) || '', names: SERVER_NAMES, jobs: scopeList(key, jobsFrom(all), j => j.address), today: denverToday() });
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const text = await req.text(); if (text.length > 4.5e6) return json({ error: 'Photos are too big. Take fewer or smaller photos.' }, 413);
  let b; try { b = JSON.parse(text); } catch (e) { return json({ error: 'bad json' }, 400); }
  const who = serverName(b.key) || (isStaff(b.key) ? (pickName(b.as) || 'Staff') : ''); if (!who) return json({ error: 'unauthorized' }, 401);
  if (b.action !== 'log') return json({ error: 'unknown action' }, 400);
  const RESULTS = ['tenant', 'household', 'noanswer', 'refused', 'posted'];
  if (!RESULTS.includes(b.result) || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) return json({ error: 'missing details' }, 400);
  if (!b.signature) return json({ error: 'Please sign before saving.' }, 400);
  const c = await cases.get(String(b.id || ''), { type: 'json' }).catch(() => null); if (!c) return json({ error: 'That eviction file is gone. Ask Terel.' }, 404);
  // save photos + signature
  const saveImg = async (dataUrl) => { const m = /^data:(image\/[a-z+]+);base64,(.+)$/.exec(String(dataUrl || '')); if (!m) return '';
    const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); await photos.set(id, Uint8Array.from(atob(m[2]), ch => ch.charCodeAt(0)), { metadata: { type: m[1], case: c.id } }); return id; };
  const photoIds = []; for (const p of (b.photos || []).slice(0, 4)) { const id = await saveImg(p); if (id) photoIds.push(id); }
  const sig = await saveImg(b.signature);
  const entry = { date: b.date, time: S(b.time, 10), result: b.result, by: who, who: S(b.who, 80), note: S(b.note, 400), photos: photoIds, signature: sig, gpsNote: '', loggedAt: Date.now() };
  let title = '', detail = '';
  const tn = names(c).join(' and ');
  if (b.kind === 'court') {
    const t = c.track; if (!t) return json({ error: 'This case has no court steps yet.' }, 400);
    t.f = t.f || {}; t.serveLog = (t.serveLog || []).concat([entry]);
    if (['tenant', 'household', 'posted'].includes(b.result)) { t.f.servedHow = b.result === 'posted' ? 'posted' : 'personal'; t.f.servedOnISO = b.date; t.f.serverName = who; t.f.servedResult = b.result; }
    title = (['tenant', 'household', 'posted'].includes(b.result) ? who + ' served the court papers: ' : who + ' tried to serve the court papers: ') + tn;
  } else {
    const n = (c.notices || []).find(x => x.id === b.nid); if (!n) return json({ error: 'That notice is gone. Ask Terel.' }, 404);
    n.service = n.service || {}; n.service.attempts = n.service.attempts || [];
    if (b.result === 'posted') {
      const st = noticeStatus(c, n); if (!st.mayPost) return json({ error: 'Not allowed to post yet: it needs ' + st.need + ' tries on different days first.' }, 400);
      n.service.posted = { date: b.date, time: S(b.time, 10), by: who, photos: photoIds, signature: sig, note: S(b.note, 400) };
    } else n.service.attempts.push(entry);
    title = (['tenant', 'household', 'posted'].includes(b.result) ? who + ' served the notice: ' : who + ' tried to serve the notice: ') + tn;
  }
  detail = (c.propertyLine || '') + ' · ' + ({ tenant: 'handed to the tenant', household: 'handed to ' + (entry.who || 'someone living there'), noanswer: 'nobody answered', refused: 'they would not take it', posted: 'posted on the door' })[b.result] + ' · ' + b.date + (entry.time ? ' ' + entry.time : '');
  c.updatedAt = Date.now(); await cases.setJSON(c.id, c);
  await addNotice({ kind: 'serve', title, detail, link: '#/evict/steps/' + c.id, once: 'serve|' + c.id + '|' + entry.loggedAt }).catch(() => {});
  return json({ ok: true });
};
export const config = { path: '/api/serve' };
