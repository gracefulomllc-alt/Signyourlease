// Every night (about 2am Denver) pull fresh tenants, payments and repair requests from Innago,
// then ring the bell for anyone short on rent (from the 6th on).
import { runInnagoSync } from '../lib/innago.mjs';
import { buildRentRoll, importFromInnago } from '../lib/rentroll.mjs';
import { lateNotices } from './innago.mjs';
export default async () => { try { const s = await runInnagoSync(); let roll = await buildRentRoll(s); if (await importFromInnago(roll).catch(() => 0)) roll = await buildRentRoll(s); await lateNotices(roll); console.log('innago sync', s.accounts.map(a => a.name + ': ' + (a.error || (a.properties.length + ' properties, ' + a.payments.length + ' payment rows, ' + a.maintenance.length + ' open tickets'))).join(' | '), '| short:', roll.rows.filter(r => r.late).length); } catch (e) { console.log('innago sync failed', e.message); } };
export const config = { schedule: '0 9 * * *' };
