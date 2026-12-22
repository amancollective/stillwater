// The pages your clients see: the booking page, the page after booking or paying, and the
// receipt. Plain HTML forms that work without JavaScript. The booking page asks only for what
// booking needs: no reasons for coming, no health questions.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nl = (s) => esc(s).replace(/\n/g, '<br>');
const length = (m) => (m >= 60 && m % 30 === 0 && m !== 50 ? `${+(m / 60).toFixed(1)} hour${m === 60 ? '' : 's'}` : `${m} minutes`);

function shell(title, inner, practice) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><link rel="stylesheet" href="/public.css"></head><body><main class="pg">${inner}</main><footer class="pg-foot">${esc(practice)}</footer></body></html>`;
}
const head = (v, h1, lede) => `<header><p class="co">${esc(v.practice)}</p><h1>${h1}</h1>${lede ? `<p class="lede">${lede}</p>` : ''}</header>`;

/** Step 1: the kinds of session. Step 2 (with one chosen): free times and contact details. */
export function bookPage(v, { type = null, times = [], values = {}, error = '' } = {}) {
  const who = esc(v.who);
  if (!type) {
    return shell(`Book with ${v.who}`, `${head(v, `Book a session with ${who}`, 'Choose the kind of session, then a time that suits you.')}
<ul class="svcs">${v.types.map((t) => `<li><a href="/book?type=${esc(t.id)}"><b>${esc(t.name)}</b><span>${length(t.minutes)}${t.online ? ', online' : ''}</span>${t.fee ? `<span class="price">${esc(t.feeMoney)}</span>` : ''}</a></li>`).join('')}</ul>
${v.policy ? `<p class="hint">${nl(v.policy)}</p>` : ''}`, v.practice);
  }
  const days = [];
  for (const t of times) { const d = days.find((x) => x.date === t.date); if (d) d.times.push(t); else days.push({ date: t.date, day: t.day, times: [t] }); }
  const chosen = String(values.at ?? '');
  return shell(`Book ${type.name} with ${v.who}`, `${head(v, esc(type.name), `${length(type.minutes)}${type.online ? ', online' : v.address ? `, at ${esc(v.address)}` : ''}${type.fee ? `, ${esc(type.feeMoney)}` : ''}. <a href="/book">Choose another kind of session</a>`)}
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
<form method="post" action="/book" class="stack">
  <input type="hidden" name="type" value="${esc(type.id)}">
  <fieldset><legend>Choose a time</legend><p class="hint">Times are in ${esc(v.tzName)}.</p>${days.length ? days.slice(0, 14).map((d) => `<div class="day"><p>${esc(d.day)}</p><div class="times">${d.times.map((t) => `<label class="time"><input type="radio" name="at" value="${t.at}" required${chosen === String(t.at) ? ' checked' : ''}><span>${esc(t.time)}</span></label>`).join('')}</div></div>`).join('') : '<p>No free times in the next few weeks. Please get in touch and we\'ll find one.</p>'}</fieldset>
  <label>Your name<input name="name" required maxlength="80" autocomplete="name" value="${esc(values.name)}"></label>
  <label>Email<input name="email" type="email" required maxlength="200" autocomplete="email" value="${esc(values.email)}"><span class="hint">For your confirmation${type.fee ? ' and receipt' : ''}.</span></label>
  <label>Mobile <span class="hint">Optional</span><input name="phone" type="tel" maxlength="30" autocomplete="tel" value="${esc(values.phone)}"></label>
  <label class="check"><input type="checkbox" name="texts" value="yes"${values.texts ? ' checked' : ''}> Text me a reminder before the session. Reply STOP to end texts.</label>
  <div class="hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
  <button type="submit">${v.takesCards && type.fee ? 'Continue to payment' : 'Book'}</button>
  <p class="hint">${v.takesCards && type.fee ? 'You\'ll pay by card on a secure page from Stripe. The time is held for 30 minutes while you pay. ' : ''}Your details are used for your appointments only. Messages say when and where, nothing more.</p>
</form>
${v.policy ? `<p class="hint">${nl(v.policy)}</p>` : ''}`, v.practice);
}

/** After booking, after paying, or after leaving the payment page. */
export function booked(v, a, { state = 'booked' } = {}) {
  const where = a.online ? (v.video ? ' The video link is in your confirmation email.' : ' It\'s online; the link will follow.') : v.address ? ` At ${esc(v.address)}.` : '';
  if (state === 'paying') return shell('Finishing your payment', `${head(v, 'Almost there', `Your payment for ${esc(a.whenLong)} hasn't come through yet. If you've just paid, it can take a minute: refresh this page.`)}`, v.practice);
  if (state === 'left') return shell('Payment not finished', `${head(v, 'Your payment isn\'t finished', `The time on ${esc(a.whenLong)} is held for you until ${esc(a.holdLabel)}.`)}<form method="post" action="/book/pay" class="stack"><input type="hidden" name="a" value="${esc(a.id)}"><input type="hidden" name="k" value="${esc(a.key)}"><button type="submit">Pay now</button></form><p><a href="/book">Choose another time</a></p>`, v.practice);
  if (state === 'gone') return shell('Time no longer held', `${head(v, 'This time isn\'t held any more', 'The payment wasn\'t finished in time, so the time was let go. Nothing was charged.')}<p><a href="/book">Choose a time</a></p>`, v.practice);
  return shell(`Booked with ${v.who}`, `${head(v, 'You\'re booked', `${esc(a.typeName)} with ${esc(v.who)}, ${esc(a.whenLong)}.${where}${a.paid ? ` Paid ${esc(a.paid.money)}; your receipt is on its way by email.` : ''} A confirmation is on its way to your email.`)}${v.policy ? `<p class="hint">${nl(v.policy)}</p>` : ''}`, v.practice);
}

/** A printable receipt. With the insurance details on, it carries what a superbill needs. */
export function receiptPage(r) {
  const p = r.practitioner;
  const row = (k, val) => (val ? `<tr><th scope="row">${esc(k)}</th><td>${esc(val)}</td></tr>` : '');
  return shell(`Receipt ${r.number} from ${r.practice}`, `
<header class="rc-head"><p class="co">${esc(r.practice)}</p><h1>${r.superbill ? 'Statement for insurance' : 'Receipt'} ${r.number}</h1><p class="lede">${esc(p.name)}${p.credentials ? `, ${esc(p.credentials)}` : ''}${p.address ? `<br>${esc(p.address)}` : ''}${p.phone ? `<br>${esc(p.phone)}` : ''}</p></header>
<section class="card"><table class="kv"><tbody>
${row('Client', r.client)}${row('Date of birth', r.dob)}${row('Date of service', r.date)}${row('Service', `${r.service}, ${r.minutes} minutes${r.online ? ', by video' : ''}`)}${row('Procedure code (CPT)', r.code)}${row('Diagnosis code (ICD-10)', r.dx)}
${r.superbill ? `${row('License', p.license)}${row('NPI', p.npi)}${row('Tax ID', p.taxId)}` : ''}
${row('Fee', r.fee)}${row('Paid', `${r.amount} on ${r.paidOn} (${r.method})`)}
</tbody></table></section>
<p class="hint noprint">Print this page or save it as a PDF from your browser's print menu.${r.superbill ? ' You can send it to your insurer for out-of-network reimbursement; whether they pay is up to your plan.' : ''}</p>`, r.practice);
}
export const notFound = (practice = '') => shell('Link not working', '<header><h1>This link isn\'t working.</h1><p class="lede">Please get in touch and we\'ll send a new one.</p></header>', practice);
