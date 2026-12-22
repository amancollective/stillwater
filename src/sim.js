// The demo: a made-up counselling practice with its clients, a few weeks of sessions, payments,
// receipts and notes. Used by the in-browser demo, the tests and the screenshots. Nothing is
// sent and nobody here is real.

import { at } from './when.js';

export const DEMO_NOW = Date.parse('2026-12-16T15:20:00Z'); // a Wednesday, 10:20 in New York
const T = (iso) => Date.parse(iso);
const NOTES = [
  'Went over the past week and what felt hardest. Agreed to try the evening wind-down plan and notice what gets in the way.',
  'Followed up on last time. The plan helped on two nights out of five. Looked at what was different on those nights.',
  'Shorter check-in today. Talked about the trip next month and how to keep the routine going while away.',
  'Reviewed goals from the first session. Two are going well; we\'ll put more time on the third next week.',
];

export async function demoSetup(w, clock) {
  const start = clock.t;
  clock.t = T('2026-10-01T14:00:00Z');
  await w.saveSettings({
    practice: 'Whitfield Counselling', email: 'dana@whitfield.example', currency: 'USD',
    practitioner: { name: 'Dana Whitfield', credentials: 'LCSW', license: 'NY LCSW 000000 (demo)', npi: '1234567890', taxId: '00-0000000', address: '12 Example Street, Suite 4, Brooklyn, NY 11201', phone: '+1 718 555 0140' },
    hours: { tz: 'America/New_York', days: [1, 2, 3, 4], from: '09:00', to: '17:00', breaks: [{ from: '12:00', to: '13:00' }], step: 60, buffer: 10, noticeHours: 24, horizonDays: 28 },
    types: [
      { id: 'ty_first', name: 'First session', minutes: 60, fee: 180, online: false, code: '90791' },
      { id: 'ty_session', name: 'Session', minutes: 50, fee: 160, online: false, code: '90834' },
      { id: 'ty_video', name: 'Video session', minutes: 50, fee: 160, online: true, code: '90834' },
    ],
    video: 'https://meet.example/whitfield-room',
    policy: 'Please give 24 hours\' notice to cancel or move a session. Sessions cancelled later are charged in full.',
    payments: { mode: 'stripe' }, reminders: { hoursBefore: 24, email: true, text: true }, receipts: { superbill: true },
  });
  const cl = (name, email, phone, more = {}) => w.saveClient(null, { name, email, phone, texts: Boolean(phone), ...more });
  const alex = await cl('Alex Morgan', 'alex.m@example.com', '+1 718 555 0151', { dob: '1988-04-12', dx: 'F41.1' });
  const jamie = await cl('Jamie Kim', 'jamie.k@example.com', '', { dob: '1993-09-30', dx: 'F43.23' });
  const riley = await cl('Riley Torres', 'riley.t@example.com', '+1 718 555 0153', { dob: '1979-01-08', dx: 'F32.1' });
  const sam = await cl('Sam Lee', 'sam.l@example.com', '+1 718 555 0154', { dob: '2000-06-21', dx: 'F41.1' });
  const jordan = await cl('Jordan Patel', 'jordan.p@example.com', '', { dob: '1985-11-02', dx: 'F43.10' });
  const casey = await cl('Casey Brooks', 'casey.b@example.com', '+1 718 555 0156', { dob: '1996-03-17', dx: 'F41.1' });
  // Weekly clients, three past weeks and this week. [client, type, weekday offset from Monday, hour in New York]
  const weekly = [[alex, 'ty_session', 2, '09:00'], [jamie, 'ty_video', 2, '11:00'], [riley, 'ty_session', 2, '14:00'], [sam, 'ty_video', 2, '15:00'], [jordan, 'ty_session', 1, '10:00'], [casey, 'ty_session', 3, '13:00']];
  const mondays = ['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21'];
  const plus = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const when = (date, time) => at(date, time, 'America/New_York');
  let k = 0;
  const appts = [];
  for (const mon of mondays) {
    for (const [c, type, off, time] of weekly) {
      const t = when(plus(mon, off), time);
      clock.t = Math.min(t - 6 * 86400e3, DEMO_NOW - 3600e3);
      appts.push({ a: await w.book({ client: c.id, type, at: t }, { check: false }), c });
    }
  }
  // Run the weeks: reminders, payments, notes. Riley pays cash at the session; the others by card.
  for (const { a, c } of appts.sort((x, y) => x.a.at - y.a.at)) {
    if (a.at - 23 * 3600e3 > DEMO_NOW) continue;
    clock.t = a.at - 23 * 3600e3; await w.tick();
    if (c !== riley && a.at - 20 * 3600e3 < DEMO_NOW) { clock.t = a.at - 20 * 3600e3; await w.paid(a.id, { method: 'card', amount: a.fee, ref: `pi_demo_${a.id.slice(3)}` }); }
    clock.t = a.at + a.minutes * 60e3 + 5 * 60e3;
    if (clock.t > DEMO_NOW) continue;
    if (c === riley) await w.paid(a.id, { method: 'cash' });
    if (a.at < T('2026-12-15T00:00:00Z')) await w.saveNote(a.id, NOTES[k++ % NOTES.length]);
  }
  // A new client booked their first session from the booking page and paid by card.
  clock.t = T('2026-12-12T22:40:00Z');
  const taylor = await w.bookingClient({ name: 'Taylor Nguyen', email: 'taylor.n@example.com', phone: '+1 718 555 0157', texts: true });
  const first = await w.book({ client: taylor.id, type: 'ty_first', at: when('2026-12-17', '16:00') }, { source: 'Booking page', check: false });
  await w.paid(first.id, { method: 'card', amount: first.fee, ref: 'pi_demo_first' });
  // Someone started booking a few minutes ago and is paying now; their time is held.
  clock.t = DEMO_NOW - 6 * 60e3;
  const morgan = await w.bookingClient({ name: 'Morgan Ellis', email: 'morgan.e@example.com', phone: '', texts: false });
  await w.book({ client: morgan.id, type: 'ty_video', at: when('2026-12-21', '11:00') }, { source: 'Booking page', check: false });
  // Casey moved next week's session; Jordan cancelled one with notice.
  clock.t = T('2026-12-15T15:00:00Z');
  const caseyNext = appts.find((x) => x.c === casey && x.a.at > T('2026-12-21T00:00:00Z')).a;
  await w.move(caseyNext.id, { at: when('2026-12-24', '10:00'), force: true });
  const jordanNext = appts.find((x) => x.c === jordan && x.a.at > T('2026-12-21T00:00:00Z')).a;
  await w.cancel(jordanNext.id);
  w.store.client(alex.id).private = await w.seal({ ...(await w.open(w.store.client(alex.id).private)), about: 'Referred by Dr. Okafor (primary care). Prefers morning sessions. Emergency contact on the intake form.' });
  clock.t = start;
  await w.tick();
  w.log('ok', 'Demo set up: Whitfield Counselling.');
  return { alex, jamie, riley, sam, jordan, casey, taylor, morgan, first };
}

/** A pretend Stripe for the demo and tests: a payment page that "pays" when you open it. */
export function fakeStripe() {
  const sessions = [];
  return {
    sessions,
    async checkout(key, o) { const id = `cs_demo_${sessions.length + 1}`; sessions.push({ id, ...o }); return { id, url: `https://checkout.stripe.example/pay/${id}` }; },
  };
}
