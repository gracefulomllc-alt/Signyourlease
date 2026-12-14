// Every night (about 2am Denver) pull fresh tenants, payments and maintenance from Innago.
import { runInnagoSync } from '../lib/innago.mjs';
export default async () => { try { const s = await runInnagoSync(); console.log('innago sync', s.accounts.map(a => a.name + ': ' + (a.error || (a.properties.length + ' properties, ' + a.payments.length + ' payment rows, ' + a.maintenance.length + ' open tickets, ' + (a.errors || []).length + ' errors'))).join(' | ')); } catch (e) { console.log('innago sync failed', e.message); } };
export const config = { schedule: '0 9 * * *' };
