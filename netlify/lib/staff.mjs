// The codes that unlock the landlord/staff side of Lease Desk.
//
// Set LEASE_DESK_STAFF_CODES in the Netlify site settings (comma separated) to
// move them out of the repo entirely. Until that's set, the built-in pair is
// used, so nothing breaks by adding this file. The other functions still carry
// their own copies; new ones should import from here.
const BUILT_IN = ['1208', '6040'];

export const STAFF_CODES = (process.env.LEASE_DESK_STAFF_CODES || '')
  .split(',').map(s => s.trim()).filter(Boolean);

// Pueblo-only owner codes (PUEBLO_OWNER_CODES) also open the staff APIs, but every list they get back is cut to Pueblo
const PUEBLO = () => String(process.env.PUEBLO_OWNER_CODES || '').split(',').map(x => x.trim()).filter(Boolean)
  .concat(String(process.env.OWNER_SCOPE_CODES || '').split(',').map(x => x.split(':')[0].trim()).filter(Boolean)); // group owner codes (TLDR, Graceful, Bregitta & Eddie)
// A full-access key can ask for the Pueblo-only view by adding "~pueblo" (the main owner's "Pueblo only" button).
// It only ever narrows what comes back, so the suffix is stripped for the access check.
export const baseKey = (v) => String(v == null ? '' : v).trim().replace(/~(pueblo|tl|be)$/, '');
export const staffCodes = () => { const a = (STAFF_CODES.length ? STAFF_CODES : BUILT_IN).concat(PUEBLO()); a.includes = (v) => Array.prototype.includes.call(a, baseKey(v)); return a; };
export const isStaff = (v) => staffCodes().includes(v);
