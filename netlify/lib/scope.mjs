// Limited owner logins. PUEBLO_OWNER_CODES (Netlify setting, comma separated) opens a Pueblo-only
// owner dashboard: every list the server sends back is cut down to the Pueblo (TLDR Enterprise) properties.
export const puebloCodes = () => String(process.env.PUEBLO_OWNER_CODES || '').split(',').map(s => s.trim()).filter(Boolean);
export const scopeOf = (key) => { const k = String(key == null ? '' : key).trim(); return puebloCodes().includes(k) || /~pueblo$/.test(k) ? 'pueblo' : ''; };
// 411 Thunderwolf Dr (formerly 411 Troy Ave), 2043 and 2045 East 4th Street, or anything TLDR Enterprise
const PUEBLO_RE = /\b411\s+(thunder\s*wolf|troy)\b|\b204[35]\s+(e\.?|east)\s*4(th)?\b|tldr\s*enterprise|\b411-thunderwolf|\b204[35]-(e|east)-4/i;
export const isPueblo = (...parts) => PUEBLO_RE.test(parts.filter(Boolean).map(String).join(' '));
// Keep only Pueblo items when the key is a Pueblo key; otherwise pass everything through
export const scopeList = (key, list, textOf) => (scopeOf(key) === 'pueblo' ? (list || []).filter(x => isPueblo(textOf(x))) : list);
