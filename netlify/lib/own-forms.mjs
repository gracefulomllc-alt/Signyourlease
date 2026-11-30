// Papers Lease Desk writes itself because no statewide court form exists.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const W = 612, H = 792, M = 64;
function wrap(font, text, size, width) {
  const out = [];
  String(text || '').split('\n').forEach(par => {
    const words = par.split(/\s+/); let line = '';
    words.forEach(w => { const t = line ? line + ' ' + w : w; if (font.widthOfTextAtSize(t, size) > width && line) { out.push(line); line = w; } else line = t; });
    out.push(line);
  });
  return out;
}
function page(doc, fonts) {
  let p = doc.addPage([W, H]); let y = H - M;
  const brk = (need) => { if (y - need < M) { p = doc.addPage([W, H]); y = H - M; } };
  const api = {
    text(t, o = {}) {
      const f = o.bold ? fonts.b : fonts.r; const size = o.size || 11; const lh = size * 1.4;
      wrap(f, t, size, W - 2 * M - (o.indent || 0)).forEach(l => {
        brk(lh);
        const x = o.center ? (W - f.widthOfTextAtSize(l, size)) / 2 : M + (o.indent || 0);
        p.drawText(l.replace(/[^\x20-\xFF]/g, ''), { x, y, size, font: f, color: rgb(0, 0, 0) }); y -= lh;
      });
      y -= o.after == null ? 4 : o.after;
    },
    line(label, x2) { brk(34); p.drawLine({ start: { x: M, y: y + 2 }, end: { x: x2 || W - M, y: y + 2 }, thickness: 0.6 }); p.drawText(label, { x: M, y: y - 10, size: 8, font: fonts.r }); y -= 30; },
    gap(n) { y -= n; },
    box(lines) {
      const top = y + 8; lines.forEach(l => api.text(l, { size: 10, after: 0 })); const bot = y + 4;
      p.drawRectangle({ x: M - 6, y: bot, width: W - 2 * M + 12, height: top - bot, borderWidth: 0.6, borderColor: rgb(0, 0, 0) }); y -= 10;
    },
  };
  return api;
}
function caption(pg, v) {
  pg.box([
    'County Court, ' + (v.county || '________') + ' County, Colorado',
    'Court Address: ' + (v.courtAddress || ''),
    'Plaintiff: ' + (v.plaintiff || ''),
    'v.',
    'Defendant(s): ' + (v.defendants || ''),
    'Case Number: ' + (v.caseNumber || '______________'),
  ]);
}

export async function buildOwn(formId, v) {
  const doc = await PDFDocument.create();
  const fonts = { r: await doc.embedFont(StandardFonts.TimesRoman), b: await doc.embedFont(StandardFonts.TimesRomanBold) };
  if (formId === 'LDREP') {
    // Page 1: affidavit (signed in front of a notary or the clerk)
    let pg = page(doc, fonts); caption(pg, v);
    pg.text('AFFIDAVIT OF REPRESENTATION OF BUSINESS ENTITY', { bold: true, center: true, size: 13, after: 2 });
    pg.text('(C.R.S. 13-1-127)', { center: true, size: 10, after: 12 });
    pg.text('I, ' + v.affiant + ', am the ' + v.affiantTitle + ' of ' + v.entity + '. I am submitting this affidavit to the Court as evidence of the authority of ' + v.rep + ' as the duly designated representative of the above-named business entity in legal proceedings.');
    pg.text('1. The full legal name of the business entity is: ' + v.entity + '.');
    pg.text('2. The entity is the following type of entity: ' + v.entityType + '.');
    pg.text('3. There are ' + v.owners + ' owner(s) of the entity, which is no more than three (3).');
    pg.text('4. I am ' + v.affiantRole + ' of the entity.');
    pg.text('5. Under the entity\'s governing documents, ' + v.rep + (v.repRole ? ' (' + v.repRole + ')' : '') + ' has been designated as the entity\'s representative for purposes of representing the entity in court proceedings involving claims having a value of $15,000.00 or less (exclusive of costs, interest, or statutory penalties). This designation remains in effect until revoked in writing by the entity or until the entity no longer qualifies as a closely held entity under C.R.S. 13-1-127.');
    pg.text('I swear or affirm under penalty of perjury that the information above is true.', { after: 18 });
    pg.line('Signature of Affiant                                                                                        Date', W - M);
    pg.line('Printed name and legal title of Affiant: ' + v.affiant + ', ' + v.affiantTitle, W - M);
    pg.gap(6);
    pg.text('Subscribed and sworn to before me this ______ day of ____________________, 20____, by ' + v.affiant + '.', { size: 10, after: 22 });
    pg.line('Notary Public / Deputy Clerk                                       My commission expires:', W - M);
    pg.text('Sign this in front of a notary or a deputy clerk. Some courts have their own version of this affidavit; if the clerk asks for theirs, use it.', { size: 8.5 });
    // Page 2: the written designation by the owners
    pg = page(doc, fonts);
    pg.text('WRITTEN CONSENT OF THE ' + (v.isLLC ? 'MEMBERS' : 'OWNERS') + ' OF ' + v.entity.toUpperCase(), { bold: true, center: true, size: 13, after: 2 });
    pg.text('Designation of Representative in County Court (C.R.S. 13-1-127)', { center: true, size: 10, after: 14 });
    pg.text('The undersigned, being all of the ' + (v.isLLC ? 'members' : 'owners') + ' of ' + v.entity + ', a ' + v.entityType + ' (the "Company"), consent to and adopt the following:');
    pg.text('RESOLVED, that ' + v.rep + (v.repRole ? ', ' + v.repRole + ' of the Company,' : '') + ' is authorized and designated to represent the Company in County Court in ' + (v.county || '________') + ' County, Colorado, in the eviction (forcible entry and detainer) case against ' + (v.defendants || '________') + ' concerning ' + (v.premises || '________') + ', and in all matters to collect any judgment entered in that case, including signing and filing papers, appearing at hearings and trials, and agreeing to settlements, for claims of $15,000.00 or less exclusive of costs, interest, and statutory penalties.');
    pg.text('This consent stays in effect until revoked in writing.', { after: 20 });
    (v.members && v.members.length ? v.members : ['']).forEach(m => { pg.line('Signature' + (m ? ' of ' + m + ', Member' : ' of Member') + '                                                       Date', W - M); });
    if (v.members && v.members.length < 3) pg.line('Signature of Member (if any)                                                      Date', W - M);
  }
  if (formId === 'LDMIL') {
    const pg = page(doc, fonts); caption(pg, v);
    const m = v.mil || {};
    pg.text('DECLARATION REGARDING MILITARY SERVICE', { bold: true, center: true, size: 13, after: 2 });
    pg.text('(Servicemembers Civil Relief Act, 50 U.S.C. 3931)', { center: true, size: 10, after: 12 });
    pg.text('I, ' + v.signer + (v.signerTitle ? ', ' + v.signerTitle + ' of ' + v.entity : '') + ', state:');
    (v.tenantsList || []).forEach((t, i) => {
      const r = (m.results || {})[t] || m.result || '';
      pg.text((i + 1) + '. ' + t + ': ' + (r === 'not' ? 'is NOT in military service. I checked the Department of Defense SCRA website (scra.dmdc.osd.mil) on ' + (m.dateText || '____________') + '. A copy of the status report is attached.'
        : r === 'yes' ? 'IS in military service, or I have reason to believe so.' : 'I am unable to determine whether this person is in military service, for this reason: ____________________________________________'), { indent: 10 });
    });
    pg.text('I declare under penalty of perjury under the law of Colorado that the foregoing is true and correct.', { after: 20 });
    pg.line('Signature                                                                                                     Date', W - M);
    pg.line('Printed name: ' + v.signer + (v.signerTitle ? ', ' + v.signerTitle : '') + '      City and state where signed: ____________________', W - M);
    pg.text('Attach the SCRA status report for each tenant. Run the search with the tenant\'s date of birth or Social Security number from the rental application. A report older than 30 days may not be accepted, so run it close to the day you ask for judgment.', { size: 8.5 });
  }
  if (formId === 'LDRENT' || formId === 'LDOFFER' || formId === 'LDMTM') {
    const r = v.renew || {}; const pg = page(doc, fonts);
    const to = (v.tenantsList || []).join(' and ');
    pg.text(v.entity || v.plaintiff || '', { bold: true, size: 12, after: 0 });
    pg.text(r.landlordAddress || '', { size: 10, after: 14 });
    pg.text(r.dateText || '', { size: 11, after: 10 });
    pg.text('To: ' + to + ', and all other occupants', { after: 0 });
    pg.text('Premises: ' + (v.premises || ''), { after: 14 });
    if (formId === 'LDRENT') {
      pg.text('NOTICE OF RENT INCREASE', { bold: true, center: true, size: 14, after: 2 });
      pg.text('(C.R.S. 38-12-701 and 38-12-702)', { center: true, size: 10, after: 14 });
      pg.text('Your monthly rent for the premises above will change as follows:');
      pg.text('Current monthly rent: ' + (r.oldRent || ''), { indent: 18, after: 0 });
      pg.text('New monthly rent: ' + (r.newRent || ''), { indent: 18, bold: true, after: 0 });
      pg.text('The new rent starts on: ' + (r.effectiveText || ''), { indent: 18, bold: true });
      pg.text('This notice is given at least 60 days before the new rent starts. Rent has not been increased in the 12 months before the new rent starts. All other terms of your tenancy stay the same unless you sign a new written lease.' + (r.withOffer ? ' A renewal lease at the new rent is offered to you with this notice.' : ''));
    }
    if (formId === 'LDOFFER') {
      pg.text('OFFER TO RENEW YOUR LEASE', { bold: true, center: true, size: 14, after: 14 });
      pg.text('Your current lease ends on ' + (r.endText || '') + '. We would like to renew it on these terms:');
      pg.text('New lease term: ' + (r.termText || ''), { indent: 18, after: 0 });
      pg.text('Monthly rent: ' + (r.newRent || ''), { indent: 18, after: 0 });
      pg.text('Other terms: the same as your current lease, updated to current Colorado law.', { indent: 18 });
      pg.text('Please tell us by ' + (r.replyByText || '') + ' whether you accept. If you accept, we will send the new lease to sign electronically. If you do not accept by that date, we will treat this offer as declined' + (r.covered ? ', and the tenancy may end with at least 90 days\' written notice under C.R.S. 38-12-1303 (tenant declined a new lease with reasonable terms).' : '.'));
    }
    if (formId === 'LDMTM') {
      pg.text('NOTICE: YOUR TENANCY CONTINUES MONTH-TO-MONTH', { bold: true, center: true, size: 14, after: 14 });
      pg.text('Your lease ends on ' + (r.endText || '') + '. Starting ' + (r.startText || '') + ', your tenancy continues from month to month on the same terms as your current lease' + (r.newRent && r.newRent !== r.oldRent ? ', except that rent will be ' + r.newRent + ' per month starting ' + (r.effectiveText || '') + ' (see the separate Notice of Rent Increase)' : ', at the same rent of ' + (r.oldRent || '') + ' per month') + '.');
      pg.text('Rent is still due on the same day each month. Either of us may end a month-to-month tenancy only with the written notice Colorado law requires (C.R.S. 13-40-107), and, for tenancies covered by C.R.S. 38-12-1303, only for a reason that law allows.');
    }
    pg.gap(16);
    pg.line('Signature: ' + (v.signer || '') + (v.signer && v.entity && v.signer !== v.entity ? ', for ' + v.entity : '') + '                                     Date', W - M);
    pg.gap(8);
    pg.text('PROOF OF DELIVERY', { bold: true, size: 11, after: 4 });
    pg.text('[  ] Handed to the tenant on ____________   [  ] Mailed first-class on ____________   [  ] Posted on the door on ____________', { size: 10 });
    pg.line('Delivered by (signature and printed name)', W - M);
  }
  if (formId === 'LDCOVER') {
    const cv = v.cover || {}; let pg = page(doc, fonts);
    pg.text(cv.title || 'Packet checklist', { bold: true, size: 16, after: 2 });
    pg.text((v.plaintiff || '') + ' v. ' + (v.defendants || '') + (v.caseNumber ? '   Case ' + v.caseNumber : ''), { size: 10 });
    pg.text((v.premises || ''), { size: 10, after: 12 });
    (cv.sections || []).forEach(sec => {
      pg.text(sec.h, { bold: true, size: 12, after: 2 });
      (sec.lines || []).forEach(l => pg.text('[  ]  ' + l, { size: 10.5, indent: 6, after: 1 }));
      pg.gap(8);
    });
    pg.text('Made by Lease Desk from your answers. Lease Desk is not a lawyer; your court\'s instructions and the judge\'s orders control.', { size: 8 });
  }
  return doc;
}
