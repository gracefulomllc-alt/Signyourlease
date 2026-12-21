// GET  ?key=<staff>                 -> { items: [...] } newest first
// POST {key, action:'clear', id}    -> mark one read
// POST {key, action:'clear-all'}    -> mark all read
// POST {key, action:'delete-read'}  -> drop everything already cleared
import { isStaff } from '../lib/staff.mjs';
import { scopeOf, scopeList, isPueblo } from '../lib/scope.mjs';
import { listNotices, saveNotices } from '../lib/notices.mjs';
const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export default async (req) => {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    if (!isStaff(url.searchParams.get('key'))) return json({ error: 'unauthorized' }, 401);
    return json({ items: scopeList(url.searchParams.get('key'), (await listNotices()).slice().reverse(), n => [n.title, n.detail].join(' ')) });
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b; try { b = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (!isStaff(b.key)) return json({ error: 'unauthorized' }, 401);
  const list = await listNotices();
  if (b.action === 'clear') { const n = list.find(x => x.id === b.id); if (n) n.read = true; }
  else if (b.action === 'clear-all') list.forEach(n => { n.read = true; });
  else if (b.action === 'unclear') { const n = list.find(x => x.id === b.id); if (n) n.read = false; }
  else if (b.action === 'delete-read') { await saveNotices(list.filter(n => !n.read)); return json({ ok: true }); }
  else return json({ error: 'unknown action' }, 400);
  await saveNotices(list); return json({ ok: true });
};

export const config = { path: '/api/notices' };
