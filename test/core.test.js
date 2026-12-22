import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demo, at, NOW } from './helpers.js';
import { dashboard } from '../src/core.js';

test('free times keep to your days, hours, breaks, notice and a gap between sessions', async () => {
  const { w } = await demo();
  const times = w.freeTimes('ty_session').map((t) => w.when(t));
  assert.equal(times[0], 'Thu 11:00 AM'); // 24 hours' notice from Wed 10:20
  assert.equal(times[1], 'Thu 2:00 PM'); // not 12 (lunch) or 1 (Casey)
  assert.ok(!times.some((t) => t.startsWith('Fri') || t.startsWith('Sat') || t.startsWith('Sun')));
  // A 50-minute session at 3:00 runs to 3:50, and with a 10-minute gap 4:00 is still free; a 60-minute one isn't.
  w.settings.hours.buffer = 15;
  assert.ok(!w.isFree('ty_session', at('2026-12-17T20:00:00Z'))); // Thu 3 PM: ends 3:50 + 15 runs into Taylor at 4
  w.settings.hours.buffer = 10;
  assert.ok(w.isFree('ty_session', at('2026-12-17T20:00:00Z')));
  // A booking held while someone pays blocks the time; once the hold runs out it doesn't.
  assert.ok(!w.isFree('ty_video', at('2026-12-21T16:00:00Z')));
});

test('the booking page books straight away, or holds the time until a card payment comes in', async () => {
  const { w, clock, sent, payments } = await demo();
  const t = w.freeTimes('ty_session')[0];
  const c = await w.bookingClient({ name: 'Quinn Avery', email: 'Quinn@Example.com', phone: '718 555 0190', texts: true });
  assert.equal(c.email, 'quinn@example.com');
  const a = await w.book({ client: c.id, type: 'ty_session', at: t }, { source: 'Booking page' });
  assert.equal(a.status, 'held');
  assert.equal(sent.length, 0); // nothing until paid
  const url = await w.checkout(a.id);
  assert.match(url, /^https:\/\/checkout\.stripe\.example\//);
  assert.equal(payments.sessions[0].amount, 16000);
  assert.match(payments.sessions[0].successUrl, /^https:\/\/care\.example\/book\/paid\?a=ap_/);
  assert.ok(payments.sessions[0].expiresAt - clock.t >= 30 * 60e3);
  assert.equal(w.isFree('ty_session', t), false);
  // Someone posts a made-up event: it doesn't match the payment page, so nothing happens.
  assert.equal(await w.stripeEvent({ type: 'checkout.session.completed', data: { object: { id: 'cs_other', metadata: { appointment: a.id }, payment_status: 'paid', amount_total: 16000 } } }), false);
  clock.t += 5 * 60e3;
  assert.equal(await w.stripeEvent({ type: 'checkout.session.completed', data: { object: { id: payments.sessions[0].id, metadata: { appointment: a.id }, payment_status: 'paid', amount_total: 16000, payment_intent: 'pi_1' } } }), true);
  assert.equal(a.status, 'booked');
  assert.equal(a.paid.method, 'card');
  assert.deepEqual(sent.map((m) => `${m.channel} ${m.subject ?? m.text.slice(0, 20)}`).sort(), [
    'email Booked: Thu 11:00 AM with Dana Whitfield', 'email Your receipt from Whitfield Counselling', 'text Hi Quinn, your appoi',
  ]);
  const receipt = sent.find((m) => /receipt/.test(m.subject));
  assert.match(receipt.text, /https:\/\/care\.example\/r\/[\w-]{20,}/);
  // Stripe sends the same event again: ignored.
  assert.equal(await w.stripeEvent({ type: 'checkout.session.completed', data: { object: { id: payments.sessions[0].id, metadata: { appointment: a.id }, payment_status: 'paid', amount_total: 16000, payment_intent: 'pi_1' } } }), false);
  // The same email books again: the same client.
  assert.equal((await w.bookingClient({ name: 'Q. Avery', email: 'quinn@example.com' })).id, c.id);
});

test('a held time is let go when the payment page runs out, and a second payment is flagged for a refund', async () => {
  const { w, clock, payments } = await demo();
  const c = await w.bookingClient({ name: 'Rowan Gale', email: 'rowan@example.com' });
  const t = w.freeTimes('ty_video')[2];
  const a = await w.book({ client: c.id, type: 'ty_video', at: t }, { source: 'Booking page' });
  await w.checkout(a.id);
  clock.t += 10 * 60e3;
  await w.checkout(a.id); // they came back and pressed Pay now
  const [one, two] = payments.sessions;
  await w.stripeEvent({ type: 'checkout.session.completed', data: { object: { id: one.id, metadata: { appointment: a.id }, payment_status: 'paid', amount_total: 16000, payment_intent: 'pi_a' } } });
  await w.stripeEvent({ type: 'checkout.session.completed', data: { object: { id: two.id, metadata: { appointment: a.id }, payment_status: 'paid', amount_total: 16000, payment_intent: 'pi_b' } } });
  assert.equal(a.extraPayments.length, 1);
  assert.match(w.data.logs[0].text, /paid twice.*Refund \$160 in your Stripe dashboard/);
  const b = await w.book({ client: c.id, type: 'ty_video', at: w.freeTimes('ty_video')[3] }, { source: 'Booking page' });
  await w.checkout(b.id);
  clock.t += 40 * 60e3;
  await w.tick();
  assert.equal(b.status, 'expired');
  assert.ok(w.isFree('ty_video', b.at));
});

test('notes and private details are encrypted; reminders say when and where, never why', async () => {
  const { w, alex, clock, sent } = await demo();
  const raw = JSON.stringify(w.store.data);
  assert.ok(!raw.includes('evening wind-down'));
  assert.ok(!raw.includes('F41.1'));
  assert.ok(!raw.includes('Dr. Okafor'));
  const file = await w.clientFile(alex.id);
  assert.equal(file.private.dx, 'F41.1');
  assert.ok(file.appointments.filter((a) => a.note).length >= 3);
  // Thursday's sessions get reminders a day ahead; the message has the time and the place only.
  clock.t = at('2026-12-22T16:00:00Z');
  const r = await w.tick();
  assert.ok(r.reminders >= 1);
  for (const m of sent) assert.doesNotMatch(m.text + (m.subject ?? ''), /F4|anxiety|note|therap/i);
  assert.ok(sent.some((m) => /a reminder of your appointment with Dana Whitfield on Wednesday December 23 at 9:00 AM\. At 12 Example Street/.test(m.text)));
  assert.ok(sent.some((m) => /Join here: https:\/\/meet\.example\/whitfield-room/.test(m.text)));
});

test('payments by cash, receipts with the insurance details, and STOP', async () => {
  const { w, riley, sent } = await demo();
  const today = w.state().appointments.find((a) => a.client === riley.id && a.date === '2026-12-16');
  const r = await dashboard(w, 'POST', `/api/appointments/${today.id}/paid`, { method: 'cash', amount: '160' });
  assert.equal(r.status, 200);
  const a = w.store.appt(today.id);
  assert.equal(a.paid.amount, 16000);
  const rc = await w.receipt(a.key);
  assert.equal(rc.code, '90834');
  assert.equal(rc.dx, 'F32.1');
  assert.equal(rc.practitioner.npi, '1234567890');
  assert.equal(rc.date, 'December 16, 2026');
  w.settings.receipts.superbill = false;
  const plain = await w.receipt(a.key);
  assert.equal(plain.dx, '');
  assert.equal(plain.code, '');
  await assert.rejects(() => w.receipt('not-a-key'), /isn't working/);
  assert.equal((await dashboard(w, 'POST', `/api/appointments/${today.id}/paid`, { method: 'cash' })).status, 409);
  assert.ok(sent.some((m) => /receipt/.test(m.subject ?? '')));
  w.incomingText('+1 718 555 0153', 'stop');
  assert.equal(w.store.client(riley.id).texts, false);
});

test('settings check what you type', async () => {
  const { w } = await demo();
  const bad = async (b, re) => { const r = await dashboard(w, 'POST', '/api/settings', b); assert.equal(r.status, 400); assert.match(r.data.error, re); };
  await bad({ practitioner: { npi: '123' } }, /10 digits/);
  await bad({ hours: { tz: 'Mars/Base' } }, /time zone/);
  await bad({ hours: { from: '17:00', to: '09:00' } }, /start before the end/);
  await bad({ types: [] }, /at least one/);
  await bad({ types: [{ name: 'Short', minutes: 5, fee: 10 }] }, /15 minutes/);
  await bad({ video: 'http://meet.example/x' }, /https/);
  await bad({ payments: { stripeKey: 'pk_live_123' } }, /sk_ or rk_/);
  w.settings.payments.webhookSecret = null;
  await bad({ payments: { mode: 'stripe' } }, /signing secret/);
  const ok = await dashboard(w, 'POST', '/api/settings', { types: [{ id: 'ty_x', name: 'Couples session', minutes: 80, fee: '220', online: false, code: '90847' }] });
  assert.equal(ok.status, 200);
  assert.equal(w.settings.types[0].fee, 22000);
});

test('moving and cancelling tell the client; a later note marks the session done', async () => {
  const { w, casey, clock, sent } = await demo();
  const next = w.state().appointments.find((a) => a.client === casey.id && a.status === 'booked');
  const free = w.freeTimes('ty_session', { except: next.id })[0];
  assert.equal((await dashboard(w, 'POST', `/api/appointments/${next.id}/move`, { at: free })).status, 200);
  assert.match(sent.at(-1).text ?? '', /is now on/);
  assert.equal((await dashboard(w, 'POST', `/api/appointments/${next.id}/move`, { at: at('2026-12-19T15:00:00Z') })).status, 409); // a Saturday
  clock.t = w.store.appt(next.id).at + 3600e3;
  await dashboard(w, 'POST', `/api/appointments/${next.id}/note`, { note: 'Check-in.' });
  assert.equal(w.store.appt(next.id).status, 'done');
  assert.ok(NOW < clock.t);
});
