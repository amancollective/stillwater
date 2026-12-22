import { Store } from '../src/store.js';
import { Stillwater } from '../src/core.js';
import * as sim from '../src/sim.js';

export const NOW = sim.DEMO_NOW;
/** Stillwater with the demo practice, and a sender that records what would have gone out. */
export async function demo({ setup = true, now = NOW } = {}) {
  const clock = { t: now };
  const sent = [];
  const send = { email: async (server, m) => { sent.push({ channel: 'email', to: m.to, subject: m.subject, text: m.text }); }, text: async (cfg, m) => { sent.push({ channel: 'text', to: m.to, text: m.body }); } };
  const payments = sim.fakeStripe();
  const w = await Stillwater.create({ store: new Store({ now: () => clock.t }), now: () => clock.t, secret: 'test', publicUrl: 'https://care.example', send, payments, demo: true });
  let d = {};
  if (setup) d = await sim.demoSetup(w, clock);
  // From here on, messages go through the recording sender.
  w.demo = false;
  w.settings.mail = { host: 'smtp.example', port: 587, user: 'u', pass: await w.seal('p'), from: 'Dana Whitfield <dana@whitfield.example>' };
  w.settings.twilio = { sid: 'AC' + '0'.repeat(32), token: await w.seal('t'), from: '+17185550100' };
  w.settings.payments.stripeKey = await w.seal('sk_test_abc');
  w.settings.payments.webhookSecret = await w.seal('whsec_abc');
  return { w, clock, sent, payments, ...d };
}
export const at = (iso) => Date.parse(iso);
