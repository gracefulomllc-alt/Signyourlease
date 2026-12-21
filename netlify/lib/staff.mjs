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
const PUEBLO = () => String(process.env.PUEBLO_OWNER_CODES || '').split(',').map(x => x.trim()).filter(Boolean);
export const staffCodes = () => (STAFF_CODES.length ? STAFF_CODES : BUILT_IN).concat(PUEBLO());
export const isStaff = (v) => staffCodes().includes(String(v == null ? '' : v));
