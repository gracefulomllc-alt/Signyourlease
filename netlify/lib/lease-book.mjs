// Every lease Lease Desk knows about: ones signed in Lease Desk (archive) plus old leases uploaded as PDFs.
// Only the newest lease for each tenant + unit counts when deciding what is expiring.
import { getStore } from '@netlify/blobs';
import { ARCHIVE_STORE } from './archive-lib.mjs';

export const IMPORT_STORE = 'imported-leases';
export const RENEW_STORE = 'renewals';
export const SETTINGS_STORE = 'settings';

const norm = (s) => String(s || '').toLowerCase().replace(/\btroy\s+ave(nue)?\b\.?/g, 'thunderwolf dr').replace(/\b(street|st|avenue|ave|drive|dr|lane|ln|court|ct|circle|cir|road|rd|boulevard|blvd)\b\.?/g, '').replace(/[^a-z0-9]/g, '');
const lastName = (s) => { const w = String(s || '').trim().split(/\s+/); return (w[w.length - 1] || '').toLowerCase(); };
export const tenancyKey = (it) => norm(it.property) + '|' + lastName((it.tenant || '').split(' and ')[0]);

export function denverToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function daysLeft(endISO, today) {
  if (!endISO) return null;
  const a = Date.UTC(...endISO.split('-').map((x, i) => i === 1 ? +x - 1 : +x)), b = Date.UTC(...today.split('-').map((x, i) => i === 1 ? +x - 1 : +x));
  return Math.round((a - b) / 86400000);
}

export async function buildBook({ today = denverToday() } = {}) {
  const archive = getStore({ name: ARCHIVE_STORE, consistency: 'strong' });
  const imported = getStore({ name: IMPORT_STORE, consistency: 'strong' });
  const renewals = getStore({ name: RENEW_STORE, consistency: 'strong' });
  const all = [];
  for (const b of (await archive.list()).blobs) {
    const m = (await archive.getMetadata(b.key).catch(() => null) || {}).metadata || {};
    all.push({ key: 'a:' + b.key, source: 'leasedesk', tenant: m.tenant || '', property: m.property || '', cityZip: m.cityZip || '', entity: m.entity || '',
      termType: m.termType || '', startDate: m.startDate || '', endDate: m.termType === 'mtm' ? '' : (m.endDate || ''), rent: m.rent || '', completedAt: m.completedAt || 0, platform: 'leasedesk', storageUnit: m.storageUnit || '' });
  }
  for (const b of (await imported.list()).blobs) {
    if (b.key.startsWith('pdf:')) continue;
    const d = await imported.get(b.key, { type: 'json' }).catch(() => null); if (!d) continue;
    all.push({ key: 'i:' + b.key, source: 'upload', tenant: [d.tenantName, d.tenantName2].filter(Boolean).join(' and '), property: (d.propertyAddress || '') + (d.unitLabel ? ', ' + d.unitLabel : ''),
      cityZip: d.cityZip || '', entity: d.entity || '', termType: d.termType || (d.endDate ? 'fixed' : 'mtm'), startDate: d.startDate || '', endDate: d.endDate || '', rent: d.rent || '',
      fileName: d.fileName || '', hasPdf: !!d.hasPdf, completedAt: d.uploadedAt || 0, platform: d.platform || '', storageUnit: d.storageUnit || '' });
  }
  const states = {};
  for (const b of (await renewals.list()).blobs) states[b.key] = await renewals.get(b.key, { type: 'json' }).catch(() => null);
  // newest lease per tenancy
  const byT = new Map();
  for (const it of all) {
    it.state = states[it.key] || null;
    const k = tenancyKey(it); const cur = byT.get(k);
    const newer = (x, y) => (x.startDate || '') > (y.startDate || '') || ((x.startDate || '') === (y.startDate || '') && (x.completedAt || 0) > (y.completedAt || 0));
    if (!cur || newer(it, cur)) { if (cur) cur.replacedBy = it.key; byT.set(k, it); } else it.replacedBy = cur.key;
  }
  for (const it of all) {
    it.daysLeft = it.endDate ? daysLeft(it.endDate, today) : null;
    it.current = !it.replacedBy && !(it.state && it.state.status === 'ended');
  }
  return all;
}

export async function getSettings() {
  const s = await getStore({ name: SETTINGS_STORE, consistency: 'strong' }).get('lease-alerts', { type: 'json' }).catch(() => null);
  return { on: true, to: 'tldrenterprise@gmail.com', ...(s || {}) };
}
export async function saveSettings(v) {
  const cur = await getSettings();
  const next = { ...cur, ...v };
  await getStore({ name: SETTINGS_STORE, consistency: 'strong' }).setJSON('lease-alerts', next);
  return next;
}
