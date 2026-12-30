// Limited owner logins. Each group's code opens the owner dashboard with only that group's properties,
// and every list the server sends back is cut down to them.
//   pueblo = TLDR (all Pueblo): 411 Thunderwolf Dr (formerly 411 Troy Ave), 2043 and 2045 E 4th St
//   tl     = Graceful (Terel & Leslie): 625 Brinn Ct, 544 E Platte Ave, plus all of Pueblo
//   be     = Bregitta & Eddie: every other property (Colorado Springs and Fountain)
// Codes live in Netlify settings, never in this public repo:
//   PUEBLO_OWNER_CODES = "<code>"          (comma separated)
//   OWNER_SCOPE_CODES  = "<code>:tl,<code>:be"  (code:group, comma separated)
const list = (v) => String(v || '').split(',').map(s => s.trim()).filter(Boolean);
export const puebloCodes = () => list(process.env.PUEBLO_OWNER_CODES);
export const groupCodes = () => { const m = {}; puebloCodes().forEach(c => { m[c] = 'pueblo'; });
  list(process.env.OWNER_SCOPE_CODES).forEach(p => { const [c, g] = p.split(':').map(s => (s || '').trim()); if (c && ['pueblo', 'tl', 'be'].includes(g)) m[c] = g; }); return m; };
// A full-access key can narrow itself with a suffix (the main owner's view picker): "<key>~pueblo", "~tl", "~be"
export const scopeOf = (key) => { const k = String(key == null ? '' : key).trim(); const g = groupCodes()[k]; if (g) return g; const m = /~(pueblo|tl|be)$/.exec(k); return m ? m[1] : ''; };

const PUEBLO_RE = /\b411\s+(thunder\s*wolf|troy)\b|\b204[35]\s+(e\.?|east)\s*4(th)?\b|tldr\s*enterprise|\b411-thunderwolf|\b204[35]-(e|east)-4/i;
const GRACEFUL_RE = /\b625\s+brinn\b|\b544\s+(e\.?|east)\s*platte\b|\b625-brinn|\b544-(e|east)-platte/i;
export const isPueblo = (...parts) => PUEBLO_RE.test(parts.filter(Boolean).map(String).join(' '));
export const groupOfText = (...parts) => { const t = parts.filter(Boolean).map(String).join(' '); return PUEBLO_RE.test(t) ? 'pueblo' : GRACEFUL_RE.test(t) ? 'tl' : 'be'; };
// Does this text belong to the group?  Graceful includes Pueblo.
export const inGroup = (g, ...parts) => { if (!g) return true; const k = groupOfText(...parts); return g === 'tl' ? (k === 'tl' || k === 'pueblo') : k === g; };
export const inScope = (key, ...parts) => inGroup(scopeOf(key), ...parts);
// Keep only the group's items when the key is a group key; otherwise pass everything through
export const scopeList = (key, items, textOf) => { const g = scopeOf(key); return g ? (items || []).filter(x => inGroup(g, textOf(x))) : items; };
