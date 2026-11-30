// Daily at 14:00 UTC (7 a.m. Mountain standard time, 8 a.m. daylight time).
import { runReminders } from '../lib/reminder-run.mjs';
import { runLeaseAlerts } from '../lib/lease-alerts.mjs';
export default async () => {
  const r = await runReminders();
  console.log('reminders', JSON.stringify(r));
  const l = await runLeaseAlerts().catch(e => ({ error: String(e.message || e) }));
  console.log('lease alerts', JSON.stringify(l));
  return new Response('ok');
};
export const config = { schedule: '0 14 * * *' };
