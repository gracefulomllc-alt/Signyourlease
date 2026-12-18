// POST {code} -> {ok} : is this a staff code? (codes live in LEASE_DESK_STAFF_CODES, not in the page)
import { isStaff } from '../lib/staff.mjs';
export default async (req) => {
  if (req.method !== 'POST') return new Response('{}', { status: 405 });
  let b = {}; try { b = await req.json(); } catch (e) {}
  await new Promise(r => setTimeout(r, 300)); // slow down guessing
  return new Response(JSON.stringify({ ok: isStaff(String(b.code || '')) }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
};
export const config = { path: '/api/staff-check' };
