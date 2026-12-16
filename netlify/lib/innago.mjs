// Innago Open API (read only). Keys live in the INNAGO_KEYS env var (never in code):
//   [{"name":"Graceful Om","clientId":"...","clientSecret":"...","apiKey":"..."}, ...]
// One entry per Innago login. Pulls properties, units + their tenants, this month's and last month's
// payments, and open maintenance tickets into one snapshot in Blobs.
import { getStore } from '@netlify/blobs';

const ID = 'https://api-my.innago.com/identity/connect/token';
const API = 'https://api-my.innago.com/openapi';
const store = () => getStore('innago');

export function innagoAccounts() {
  try { const a = JSON.parse(process.env.INNAGO_KEYS || '[]'); return Array.isArray(a) ? a.filter(x => x && x.clientId && x.clientSecret && x.apiKey) : []; } catch (e) { return []; }
}
const slug = (s) => String(s || 'acct').toLowerCase().replace(/[^a-z0-9]+/g, '-');

async function tokenFor(acct) {
  const st = store(); const k = 'token:' + slug(acct.name || acct.clientId);
  const cur = await st.get(k, { type: 'json' }).catch(() => null);
  if (cur && cur.access && cur.exp > Date.now() + 120000) return cur.access;
  const form = (o) => new URLSearchParams(o).toString();
  const call = async (body) => {
    const r = await fetch(ID, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'x-api-key': acct.apiKey }, body: form(body) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
    if (!r.ok || !j || !j.access_token) throw new Error('Innago sign-in failed (' + r.status + ')' + (j && (j.error_description || j.error) ? ': ' + (j.error_description || j.error) : ''));
    return j;
  };
  let j = null;
  if (cur && cur.refresh && cur.refreshExp > Date.now()) {
    try { j = await call({ refresh_token: cur.refresh, client_id: acct.clientId, client_secret: acct.clientSecret, grant_type: 'refresh_token' }); } catch (e) { j = null; }
  }
  if (!j) j = await call({ username: acct.clientId, password: acct.clientSecret, client_id: acct.clientId, client_secret: acct.clientSecret, grant_type: 'password' });
  const rec = { access: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000, refresh: j.refresh_token || (cur && cur.refresh) || '', refreshExp: j.refresh_token ? Date.now() + 29 * 86400000 : (cur && cur.refreshExp) || 0 };
  await st.setJSON(k, rec);
  return rec.access;
}

async function api(acct, tok, path, body, method) {
  const r = await fetch(API + path, (body || method) ? { method: method || 'POST', headers: { Authorization: 'Bearer ' + tok, 'x-api-key': acct.apiKey, accept: 'application/json', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined } : { headers: { Authorization: 'Bearer ' + tok, 'x-api-key': acct.apiKey, accept: 'application/json' } });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (!r.ok) { const msg = j && j.error && j.error.errorMessage; const e = new Error(path.split('?')[0] + ' → ' + r.status + (msg ? ' ' + msg : '')); e.status = r.status; throw e; }
  return j && 'data' in j ? j.data : j;
}
// First array found in a response object (field names vary between endpoints)
const arr = (d, names) => { if (Array.isArray(d)) return d; if (!d) return []; for (const n of names) if (Array.isArray(d[n])) return d[n]; for (const v of Object.values(d)) if (Array.isArray(v)) return v; return []; };
const pages = (d) => { const p = d && (d.pagingModel || d.paging); return p ? (p.pageCount || 1) : 1; };
const pick = (o, ...ks) => { for (const k of ks) if (o && o[k] != null && o[k] !== '') return o[k]; return ''; };
const addr = (a) => !a ? '' : typeof a === 'string' ? a : [a.line1 || a.addressLine1 || a.address1 || a.street, a.line2 || a.addressLine2].filter(Boolean).join(' ');
// find a value anywhere in an object (2 levels deep) whose key matches a pattern
const deep = (o, re, depth = 0) => { if (!o || typeof o !== 'object' || depth > 2) return ''; for (const [k, v] of Object.entries(o)) if (re.test(k) && v != null && v !== '' && typeof v !== 'object') return v; for (const v of Object.values(o)) if (v && typeof v === 'object' && !Array.isArray(v)) { const r = deep(v, re, depth + 1); if (r !== '') return r; } return ''; };
function personOf(t) {
  let first = pick(t, 'firstName', 'userFirstName', 'tenantFirstName') || deep(t, /first.?name/i), last = pick(t, 'lastName', 'userLastName', 'tenantLastName') || deep(t, /last.?name/i);
  if (!first && !last) { const full = String(pick(t, 'name', 'fullName', 'tenantName', 'userName', 'displayName') || deep(t, /^(full.?name|tenant.?name|display.?name|name)$/i)).trim(); const w = full.split(/\s+/); last = w.length > 1 ? w.pop() : ''; first = w.join(' '); }
  const email = pick(t, 'email', 'userEmail', 'emailAddress') || deep(t, /e.?mail/i);
  const phone = String(pick(t, 'phoneNumber', 'phone', 'mobileNumber', 'cellPhone') || deep(t, /phone|mobile|cell/i)).replace(/\D/g, '').replace(/^1(\d{10})$/, '$1');
  return { uid: pick(t, 'tenantUid', 'userUid', 'uid', 'id') || deep(t, /^(tenant|user)uid$/i), first: String(first || ''), last: String(last || ''), email: String(email || ''), phone };
}
const keysOf = (o) => (o && typeof o === 'object' ? Object.keys(o).slice(0, 40) : []);

async function pool(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k).catch(e => ({ __err: e.message })); } })); return out; }

function denverYM(offset = 0) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  let y = +p.find(x => x.type === 'year').value, m = +p.find(x => x.type === 'month').value + offset;
  while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; }
  return { y, m };
}

async function syncAccount(acct) {
  const t0 = Date.now(); const out = { name: acct.name || 'Innago', properties: [], payments: [], maintenance: [], errors: [], shape: {} };
  const tok = await tokenFor(acct);
  // properties
  let pg = 1, total = 1; const props = [];
  do { const d = await api(acct, tok, '/v1/properties?pageNumber=' + pg); if (pg === 1) out.shape.properties = keysOf(d); const list = arr(d, ['properties']); if (pg === 1 && list[0]) out.shape.property = keysOf(list[0]); props.push(...list); total = pages(d); pg++; } while (pg <= total && pg < 20);
  // units + tenants of each unit
  await pool(props.filter(p => !p.isArchived), 4, async (p) => {
    const puid = pick(p, 'propertyUid', 'uid', 'id');
    const P = { uid: puid, name: pick(p, 'name', 'propertyName'), address: addr(p.address), city: (p.address && (p.address.city || '')) || '', units: [] };
    out.properties.push(P);
    let units = [];
    try { const d = await api(acct, tok, '/v1/properties/' + puid + '/units'); units = arr(d, ['units']); if (units[0] && !out.shape.unit) out.shape.unit = keysOf(units[0]); } catch (e) { out.errors.push(e.message); }
    await pool(units, 4, async (u) => {
      const uuid = pick(u, 'unitUid', 'propertyUnitUid', 'uid', 'id');
      const U = { uid: uuid, name: pick(u, 'name', 'unitName', 'unitNumber'), rent: pick(u, 'rent', 'rentAmount', 'monthlyRent'), tenants: [] };
      P.units.push(U);
      try {
        const d = await api(acct, tok, '/v1/properties/' + puid + '/units/' + uuid);
        if (!out.shape.unitDetail) out.shape.unitDetail = keysOf(d);
        const ts = arr(d, ['tenants']); if (ts[0] && !out.shape.tenant) out.shape.tenant = keysOf(ts[0]);
        if (d && d.unit && !U.rent) U.rent = pick(d.unit, 'rent', 'rentAmount', 'monthlyRent');
        U.tenants = ts.map(personOf);
        if (ts[0] && !out.shape.tenantSample) out.shape.tenantSample = Object.fromEntries(Object.entries(ts[0]).slice(0, 30).map(([k, v]) => [k, v == null ? null : typeof v === 'object' ? (Array.isArray(v) ? 'array' : 'object:' + Object.keys(v).slice(0, 12).join(',')) : typeof v]));
      } catch (e) { out.errors.push(e.message); }
    });
  });
  // leases (Innago turns this on per account): Innago's rent for each unit, and names if the unit had none
  try {
    let pg = 1, total = 1; const leases = [];
    do { const d = await api(acct, tok, '/v1/leases?pageNumber=' + pg); const list = arr(d, ['list', 'leases']); if (list[0] && !out.shape.lease) out.shape.lease = keysOf(list[0]); leases.push(...list); total = pages(d); pg++; } while (pg <= total && pg < 20);
    const lc = (x) => String(x || '').toLowerCase().trim();
    for (const L of leases.filter(l => l.isActiveLease !== false && !l.isExpiredLease)) {
      const uUid = pick(L, 'propertyUnitUid', 'unitUid');
      for (const P of out.properties) for (const U of P.units) {
        if ((uUid && U.uid === uUid) || (lc(L.propertyUnitName) === lc(U.name) && (lc(L.propertyName) === lc(P.name) || lc(addr(L.propertyAddress)) === lc(P.address)))) {
          U.leaseRent = +pick(L, 'rentAmount', 'rent') || U.leaseRent || 0; U.leaseUid = pick(L, 'leaseUid') || U.leaseUid || ''; U.leaseStart = String(L.startDate || '').slice(0, 10); U.leaseEnd = String(L.endDate || '').slice(0, 10); U.deposit = +pick(L, 'depositAmount') || 0; U.dueOn = pick(L, 'dueOn');
          if (!(U.tenants || []).some(t => t.first || t.last)) U.tenants = arr(L.tenants || [], []).map(personOf);
        }
      }
    }
    out.leasesOn = true;
  } catch (e) { out.leasesOn = false; if (!/ 40[134]/.test(e.message)) out.errors.push(e.message); }
  // payments for this month and last month, per property
  for (const off of [0, -1]) {
    const { y, m } = denverYM(off);
    await pool(out.properties, 3, async (P) => {
      let pg = 1, total = 1;
      do {
        let d; try { d = await api(acct, tok, `/v1/payments?DueInYear=${y}&DueInMonth=${m}&PropertyUid=${P.uid}&PageNumber=${pg}`); } catch (e) { if (!/no record/i.test(e.message)) out.errors.push(e.message); break; }
        const rows = arr(d, ['payments', 'list', 'paymentResponseModel']);
        if (rows[0] && !out.shape.paymentRow) out.shape.paymentRow = keysOf(rows[0]);
        for (const r of rows) {
          const pays = arr(r.paymentsResults || r.payments || r.paymentDetails || r.paymentInfoResponseModel || [], []);
          if (pays[0] && !out.shape.payment) out.shape.payment = keysOf(pays[0]);
          const ten = r.tenant || r.tenantInfo || {};
          out.payments.push({
            y, m, property: P.uid, lease: pick(r, 'leaseUid'),
            unit: pick(r, 'unitUid', 'propertyUnitUid') || pick(r.unit || {}, 'unitUid', 'uid'), unitName: pick(r, 'unitName', 'propertyUnitName') || pick(r.unit || {}, 'name'),
            tenant: pick(r, 'tenantUid', 'userUid') || pick(ten, 'tenantUid', 'userUid', 'uid') || deep(r, /^(tenant|user)uid$/i), tenantName: (() => { const q = personOf({ ...ten, ...r }); return [q.first, q.last].filter(Boolean).join(' '); })(), person: (() => { const q = personOf({ ...ten, ...r }); return q.first || q.last ? q : null; })(),
            total: +pick(r, 'totalPayment', 'totalAmount') || pays.filter(p => !/reject|revers/i.test(String(p.paymentStatus || ''))).reduce((t, p) => t + (+p.amount || 0), 0),
            due: +pick(r, 'totalDue', 'amountDue', 'invoiceAmount', 'rentAmount') || 0,
            items: pays.slice(0, 12).map(p => ({ date: String(p.paymentDate || '').slice(0, 10), amount: +p.amount || 0, status: String(p.paymentStatus || ''), mode: String(p.paymentMode || ''), cat: String(p.paymentCategory || '') })),
          });
        }
        total = pages(d); pg++;
      } while (pg <= total && pg < 10);
    });
  }
  // open maintenance (new, old, reopened)
  try {
    let pg = 1, total = 1;
    do {
      const d = await api(acct, tok, '/v2/maintenances?Statuses=1&Statuses=2&Statuses=4&PageNumber=' + pg);
      const list = arr(d, ['maintenances', 'list', 'items']); if (list[0] && !out.shape.maintenance) out.shape.maintenance = keysOf(list[0]);
      for (const x of list) out.maintenance.push({ acct: acct.name || 'Innago',
        uid: pick(x, 'maintenanceUid', 'uid', 'id'), title: pick(x, 'maintenanceTicketName', 'ticketName', 'title', 'name'), desc: String(pick(x, 'description')).slice(0, 400),
        urgent: !!(x.isUrgent), category: String(pick(x, 'maintenanceCategory', 'category', 'categoryName')),
        property: pick(x, 'propertyUid') || (typeof x.property === 'object' ? pick(x.property || {}, 'propertyUid') : ''), propertyName: pick(x, 'propertyName', 'propertyAddress') || (typeof x.property === 'object' ? pick(x.property || {}, 'name') : String(x.property || '')),
        unitName: pick(x, 'unitName', 'propertyUnitName') || (typeof x.unit === 'object' ? pick(x.unit || {}, 'name') : String(x.unit || '')), tenantName: [pick(x, 'tenantFirstName', 'firstName'), pick(x, 'tenantLastName', 'lastName')].filter(Boolean).join(' ') || pick(x, 'tenantName', 'personName'),
        status: String(pick(x, 'requestStatus', 'status', 'maintenanceStatus', 'statusName')),
        created: String(pick(x, 'dateSubmitted', 'createdDate', 'createdOn', 'requestedDate', 'dateCreated')).slice(0, 10),
      });
      total = pages(d); pg++;
    } while (pg <= total && pg < 10);
  } catch (e) { out.errors.push(e.message); }
  out.ms = Date.now() - t0;
  return out;
}

export async function runInnagoSync() {
  const accts = innagoAccounts();
  const snap = { at: Date.now(), accounts: [] };
  for (const a of accts) {
    try { snap.accounts.push(await syncAccount(a)); }
    catch (e) { snap.accounts.push({ name: a.name || 'Innago', error: e.message, properties: [], payments: [], maintenance: [], errors: [] }); }
  }
  if (!accts.length) snap.error = 'No Innago keys are set up yet.';
  await store().setJSON('snapshot', snap);
  return snap;
}
export async function innagoSnapshot() { return await store().get('snapshot', { type: 'json' }).catch(() => null); }

// ---- writing to Innago (only when the owner confirms each one)
const acctByName = (name) => innagoAccounts().find(a => (a.name || 'Innago') === name);
// Open invoices on a lease, oldest due first
export async function openInvoices(acctName, leaseUid, tenantUid) {
  const acct = acctByName(acctName); if (!acct) throw new Error('That Innago account is not set up.');
  const tok = await tokenFor(acct); const out = []; let pg = 1, total = 1;
  // by lease when we know it, otherwise by tenant
  const q = leaseUid ? 'leaseUid=' + encodeURIComponent(leaseUid) : 'tenantUid=' + encodeURIComponent(tenantUid);
  do { const d = await api(acct, tok, '/v1/invoices?' + q + '&pageNumber=' + pg); out.push(...arr(d, ['invoices', 'list', 'invoiceShortInfoList'])); total = pages(d); pg++; } while (pg <= total && pg < 10);
  return out.map(v => ({ uid: pick(v, 'invoiceUid', 'uid'), number: pick(v, 'invoiceNumber'), amount: +pick(v, 'amount') || 0, status: String(pick(v, 'invoiceStatus', 'status')), due: String(pick(v, 'invoiceDueDate', 'dueDate')).slice(0, 10) }))
    .filter(v => v.uid && !/fully\s*paid|^paid$/i.test(v.status)).sort((a, b) => a.due.localeCompare(b.due));
}
export async function recordPayment(acctName, invoiceUid, tenantUid, amount) {
  const acct = acctByName(acctName); if (!acct) throw new Error('That Innago account is not set up.');
  const tok = await tokenFor(acct);
  const d = await api(acct, tok, '/v1/invoices/' + encodeURIComponent(invoiceUid) + '/payments', { tenantUid, amount: Math.round(amount * 100) / 100 });
  return { paymentUid: d && (d.paymentUid || d.uid) || '' };
}

async function leaseForTenant(acct, tok, tenantUid) {
  let pg = 1, total = 1;
  do { const d = await api(acct, tok, '/v1/leases?pageNumber=' + pg); const list = arr(d, ['list', 'leases']);
    const hit = list.find(L => L.isActiveLease !== false && arr(L.tenants || [], []).some(t => personOf(t).uid === tenantUid)); if (hit) return pick(hit, 'leaseUid');
    total = pages(d); pg++; } while (pg <= total && pg < 20);
  return '';
}
// A charge (invoice) on a tenant's lease: storage, utilities, damage, other
export async function createCharge(acctName, { tenantUid, leaseUid, amount, dueDate, item }) {
  const acct = acctByName(acctName); if (!acct) throw new Error('That Innago account is not set up.');
  const tok = await tokenFor(acct);
  const lu = leaseUid || await leaseForTenant(acct, tok, tenantUid);
  if (!lu) throw new Error('Innago doesn\u2019t show an active lease for this tenant, so it can\u2019t take a charge.');
  const d = await api(acct, tok, '/v1/invoices', { tenantUid, leaseUid: lu, amount: Math.round(amount * 100) / 100, dueDate: String(dueDate).slice(0, 10) + 'T12:00:00Z', item: String(item || '').slice(0, 200) });
  return { invoiceUid: d && (d.invoiceUid || d.uid) || '' };
}
// A repair request (maintenance ticket)
export async function createTicket(acctName, t) {
  const acct = acctByName(acctName); if (!acct) throw new Error('That Innago account is not set up.');
  const tok = await tokenFor(acct);
  const body = { maintenanceTicketName: String(t.name || '').slice(0, 100), description: String(t.description || t.name || '').slice(0, 1024), selectedProperties: [t.propertyUid],
    maintenanceCategory: Math.min(7, Math.max(1, +t.category || 7)), isUrgent: !!t.urgent, isNotifyTenant: !!(t.notifyTenant && t.unitUid), ...(t.unitUid ? { selectedPropertyUnits: [t.unitUid] } : {}), ...(t.tenantUid ? { tenantUid: t.tenantUid } : {}), ...(t.files && t.files.length ? { files: t.files.slice(0, 10) } : {}) };
  const d = await api(acct, tok, '/v2/maintenances', body);
  return { maintenanceUid: d && (d.maintenanceUid || d.uid) || '' };
}
// Resolve (111) or reopen (113) a repair request
export async function setTicketStatus(acctName, uid, resolved) {
  const acct = acctByName(acctName); if (!acct) throw new Error('That Innago account is not set up.');
  const tok = await tokenFor(acct);
  await api(acct, tok, '/v2/maintenances/' + encodeURIComponent(uid) + '/status/' + (resolved ? 111 : 113), null, 'PATCH');
  return { ok: true };
}
