// Property expenses (repairs, utilities, supplies...) with the vendor's bill attached. Staff only.
// GET  ?key                      -> { items: [...] } newest first
// GET  ?key&file=<id>            -> the attached bill (photo/PDF)
// POST {key, action:'save', expense:{...}, fileBase64?, fileName?, fileType?}
// POST {key, action:'delete', id}
import { getStore } from '@netlify/blobs';
import { isStaff } from '../lib/staff.mjs';
const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
export const expStore = () => getStore({ name: 'expenses', consistency: 'strong' });
const S = (v, n) => String(v == null ? '' : v).slice(0, n);
const CATS = ['Repair', 'Maintenance', 'Utilities', 'Supplies', 'Insurance', 'Property tax', 'HOA', 'Cleaning', 'Landscaping', 'Other'];
export default async (req) => {
  const url = new URL(req.url); const st = expStore();
  if (req.method === 'GET') {
    if (!isStaff(url.searchParams.get('key'))) return json({ error: 'unauthorized' }, 401);
    const fid = url.searchParams.get('file');
    if (fid) {
      if (!/^x[a-z0-9]{6,30}$/.test(fid)) return json({ error: 'bad id' }, 400);
      const rec = await st.get(fid, { type: 'json' }).catch(() => null); const bytes = await st.get('file:' + fid, { type: 'arrayBuffer' }).catch(() => null);
      if (!rec || !bytes) return json({ error: 'not found' }, 404);
      return new Response(bytes, { headers: { 'Content-Type': rec.fileType || 'application/octet-stream', 'Content-Disposition': 'inline; filename="' + (rec.fileName || 'bill').replace(/[^\w.\- ]/g, '') + '"', 'Cache-Control': 'private, max-age=300' } });
    }
    const { blobs } = await st.list(); const items = [];
    await Promise.all(blobs.filter(b => !b.key.startsWith('file:')).map(async b => { const r = await st.get(b.key, { type: 'json' }).catch(() => null); if (r) items.push(r); }));
    items.sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.at || 0) - (a.at || 0));
    return json({ items, categories: CATS });
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b; try { b = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (!isStaff(b.key)) return json({ error: 'unauthorized' }, 401);
  if (b.action === 'save') {
    const e = b.expense || {}; const amt = Math.round((parseFloat(e.amount) || 0) * 100) / 100;
    if (!(amt > 0) || !e.slug || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) return json({ error: 'Amount, property and date are required.' }, 400);
    const id = /^x[a-z0-9]{6,30}$/.test(e.id || '') ? e.id : 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const prev = await st.get(id, { type: 'json' }).catch(() => null);
    const rec = { ...(prev || {}), id, slug: S(e.slug, 80), property: S(e.property, 160), unit: S(e.unit, 60), pid: S(e.pid, 120), date: e.date, vendor: S(e.vendor, 120), amount: amt,
      category: CATS.includes(e.category) ? e.category : 'Other', note: S(e.note, 600), at: (prev && prev.at) || Date.now() };
    if (b.fileBase64) {
      const bytes = Uint8Array.from(atob(b.fileBase64), c => c.charCodeAt(0)); if (bytes.length > 6e6) return json({ error: 'That file is over 6 MB.' }, 413);
      await st.set('file:' + id, bytes); rec.hasFile = true; rec.fileName = S(b.fileName || 'bill', 120); rec.fileType = S(b.fileType || 'application/octet-stream', 80);
    }
    await st.setJSON(id, rec); return json({ ok: true, expense: rec });
  }
  if (b.action === 'mark') { // remember what was done in Innago for this expense
    const id = String(b.id || ''); const rec = await st.get(id, { type: 'json' }).catch(() => null); if (!rec) return json({ error: 'not found' }, 404);
    if (b.innagoTicket) rec.innagoTicket = S(b.innagoTicket, 60); if (b.charged) rec.charged = { amount: +b.charged.amount || 0, tenant: S(b.charged.tenant, 120), at: Date.now() };
    await st.setJSON(id, rec); return json({ ok: true, expense: rec });
  }
  if (b.action === 'delete') { const id = String(b.id || ''); if (!/^x[a-z0-9]{6,30}$/.test(id)) return json({ error: 'bad id' }, 400); await st.delete(id).catch(() => {}); await st.delete('file:' + id).catch(() => {}); return json({ ok: true }); }
  return json({ error: 'unknown action' }, 400);
};
export const config = { path: '/api/expenses' };
