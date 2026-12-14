// GET  ?key=<staff>              -> last Innago snapshot (read-only copy of Innago data)
// POST {key, action:'sync'}      -> pull fresh from Innago now
import { isStaff } from '../lib/staff.mjs';
import { runInnagoSync, innagoSnapshot, innagoAccounts } from '../lib/innago.mjs';
const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
export default async (req) => {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    if (!isStaff(url.searchParams.get('key'))) return json({ error: 'unauthorized' }, 401);
    return json({ snapshot: await innagoSnapshot(), accounts: innagoAccounts().map(a => a.name || 'Innago') });
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b; try { b = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (!isStaff(b.key)) return json({ error: 'unauthorized' }, 401);
  if (b.action === 'sync') { try { return json({ snapshot: await runInnagoSync() }); } catch (e) { return json({ error: e.message }, 500); } }
  return json({ error: 'unknown action' }, 400);
};
export const config = { path: '/api/innago' };
