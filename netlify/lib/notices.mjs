// Owner-dashboard notifications: a short list of things that happened (a lease signed, an inquiry, a link opened).
// Best-effort: a notice that fails to save never blocks the signing or form it came from.
import { getStore } from '@netlify/blobs';

const store = () => getStore({ name: 'notices', consistency: 'strong' });
const s = (v, n) => String(v == null ? '' : v).slice(0, n);

export async function addNotice({ kind, title, detail = '', link = '', once = '' }) {
  try {
    const st = store();
    if (once) {
      const seen = (await st.get('seen', { type: 'json' }).catch(() => null)) || {};
      if (seen[once]) return;
      seen[once] = Date.now();
      const keys = Object.keys(seen); if (keys.length > 3000) keys.sort((a, b) => seen[a] - seen[b]).slice(0, keys.length - 3000).forEach(k => delete seen[k]);
      await st.setJSON('seen', seen);
    }
    const list = (await st.get('list', { type: 'json' }).catch(() => null)) || [];
    list.push({ id: Math.random().toString(36).slice(2, 10) + Date.now().toString(36), at: Date.now(), kind: s(kind, 20), title: s(title, 200), detail: s(detail, 600), link: s(link, 200), read: false });
    await st.setJSON('list', list.slice(-300));
  } catch (e) { /* never block the caller */ }
}

export async function listNotices() { return (await store().get('list', { type: 'json' }).catch(() => null)) || []; }
export async function saveNotices(list) { await store().setJSON('list', list.slice(-300)); }
