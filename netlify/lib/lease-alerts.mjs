// Emails at 90, 60, and 30 days before a lease ends (once each). Skips leases already handled.
import { getStore } from '@netlify/blobs';
import { buildBook, getSettings, RENEW_STORE, denverToday } from './lease-book.mjs';
import { sendMail, parseEmails, reminderHtml, mailConfigured } from './mailer.mjs';

const MARKS = [90, 60, 30];
export async function runLeaseAlerts({ now = new Date(), send = sendMail, site = 'https://lease-desk.netlify.app' } = {}) {
  const out = { sent: 0, skipped: 0 };
  const settings = await getSettings(); const to = parseEmails(settings.to);
  if (!settings.on || !to.length || !mailConfigured()) return { ...out, off: true };
  const today = denverToday(now);
  const book = await buildBook({ today });
  const renewals = getStore({ name: RENEW_STORE, consistency: 'strong' });
  for (const it of book) {
    if (!it.current || it.daysLeft == null || it.daysLeft > 90 || it.daysLeft < 0) continue; // after the end date it's simply month-to-month
    const st = it.state || {};
    if (st.status === 'done' || st.status === 'ended') continue;
    const sent = st.alerts || {};
    const due = MARKS.filter(m => it.daysLeft <= m && !sent[m]);
    if (!due.length) continue;
    const mark = Math.min(...due); // send only the most urgent one that's due
    const when = it.daysLeft < 0 ? 'ended ' + (-it.daysLeft) + ' day' + (it.daysLeft === -1 ? '' : 's') + ' ago' : it.daysLeft === 0 ? 'ends today' : 'ends in ' + it.daysLeft + ' day' + (it.daysLeft === 1 ? '' : 's');
    const subject = 'Lease ' + when + ': ' + it.tenant + ', ' + it.property;
    const text = `The lease for ${it.tenant} at ${it.property}${it.cityZip ? ', ' + it.cityZip : ''} ${when} (${it.endDate}).\n\nIf you do nothing, it goes month-to-month on the same terms the day after it ends. To renew, raise the rent, or not renew instead, open Lease Desk. A rent increase needs at least 60 days' written notice, and not renewing a tenant of 12 months or more needs a reason the law allows and at least 90 days' notice.`;
    const link = site + '/#/renewals/' + encodeURIComponent(it.key);
    try {
      await send({ to, subject, text: text + '\n\nOpen it: ' + link, html: reminderHtml(subject, text, link) });
      const fresh = (await renewals.get(it.key, { type: 'json' }).catch(() => null)) || {};
      fresh.alerts = { ...(fresh.alerts || {}) }; due.forEach(m => { fresh.alerts[m] = Date.now(); });
      await renewals.setJSON(it.key, fresh); out.sent++;
    } catch (e) { out.skipped++; }
  }
  return out;
}
