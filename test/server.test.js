import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from '../server.mjs';
import { NOW } from './helpers.js';

const TOKEN = 'twilio-auth-token';
const WHSEC = 'whsec_testsecret123';
const sign = (url, params) => crypto.createHmac('sha1', TOKEN).update(url + Object.keys(params).sort().map((k) => k + params[k]).join('')).digest('base64');
const stripeSig = (body, t = Math.floor(NOW / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', WHSEC).update(`${t}.${body}`).digest('hex')}`;

test('sign-in, booking with a card payment, the webhook, the receipt, and STOP by text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillwater-'));
  const sent = [];
  const stripeCalls = [];
  const sender = { email: async (s, m) => { sent.push({ channel: 'email', ...m }); }, text: async (s, m) => { sent.push({ channel: 'text', ...m }); } };
  const fakeFetch = async (url, init) => {
    stripeCalls.push({ url: String(url), auth: init.headers.Authorization, body: new URLSearchParams(init.body) });
    return new Response(JSON.stringify({ id: `cs_test_${stripeCalls.length}`, url: `https://checkout.stripe.com/c/pay/cs_test_${stripeCalls.length}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const server = await createServer({ env: { STILLWATER_PASSWORD: 'correct horse', STILLWATER_PUBLIC_URL: 'https://care.example' }, dataDir: dir, log: () => {}, now: () => NOW, sender, fetch: fakeFetch });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, p, body, headers = {}) => {
    const form = typeof body === 'string';
    const res = await fetch(base + p, { method, redirect: 'manual', headers: { 'X-Stillwater': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' } : {}), ...headers }, body: body ? (form ? body : JSON.stringify(body)) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = text; try { data = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, data, headers: res.headers };
  };
  try {
    assert.equal((await call('GET', '/api/state')).status, 401);
    assert.equal((await call('POST', '/api/login', { password: 'nope' })).status, 401);
    assert.equal((await call('POST', '/api/login', { password: 'correct horse' })).status, 200);
    const saved = await call('POST', '/api/settings', { practice: 'Fern Counselling', practitioner: { name: 'Lee Fern', credentials: 'LMHC' }, email: 'lee@fern.example', mail: { host: 'smtp.example', port: 587, user: 'u', pass: 'p', from: 'Lee Fern <lee@fern.example>' }, twilio: { sid: 'AC' + 'a'.repeat(32), token: TOKEN, from: '+12125550199' }, payments: { mode: 'stripe', stripeKey: 'sk_test_abc123', webhookSecret: WHSEC } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.settings.payments.keySet, true);
    assert.ok(!JSON.stringify(saved.data).includes('sk_test_abc123'));
    // The booking page, without JavaScript.
    const list = await call('GET', '/book');
    assert.equal(list.status, 200);
    assert.match(list.data, /Book a session with Lee Fern/);
    assert.match(list.headers.get('content-security-policy'), /default-src 'none'/);
    const page = await call('GET', '/book?type=ty_session');
    assert.match(page.data, /Continue to payment/);
    const first = /name="at" value="(\d+)"/.exec(page.data)[1];
    const form = new URLSearchParams({ type: 'ty_session', at: first, name: 'Ola Berg', email: 'ola@example.com', phone: '212 555 0177', texts: 'yes' }).toString();
    const go = await call('POST', '/book', form);
    assert.equal(go.status, 303);
    assert.equal(go.headers.get('location'), 'https://checkout.stripe.com/c/pay/cs_test_1');
    assert.equal(stripeCalls[0].auth, 'Bearer sk_test_abc123');
    assert.equal(stripeCalls[0].body.get('line_items[0][price_data][unit_amount]'), '14000');
    const apptId = stripeCalls[0].body.get('metadata[appointment]');
    assert.equal(sent.length, 0);
    // The time is held: nobody else can take it.
    const again = await call('POST', '/book', form);
    assert.equal(again.status, 400);
    assert.match(again.data, /just taken/);
    // Back from Stripe before the webhook: "almost there".
    const success = new URL(stripeCalls[0].body.get('success_url'));
    assert.equal(success.origin, 'https://care.example');
    const back = await call('GET', success.pathname + success.search);
    assert.match(back.data, /Almost there/);
    assert.equal((await call('GET', `/book/paid?a=${apptId}&k=wrong-key-wrong-key`)).status, 404);
    // A webhook that isn't signed is turned away; a signed one books it.
    const event = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_1', metadata: { appointment: apptId }, payment_status: 'paid', amount_total: 14000, payment_intent: 'pi_123' } } });
    assert.equal((await call('POST', '/stripe/webhook', event, { 'Content-Type': 'application/json', 'Stripe-Signature': 't=1,v1=abc' })).status, 400);
    assert.equal((await call('POST', '/stripe/webhook', event, { 'Content-Type': 'application/json', 'Stripe-Signature': stripeSig(event, Math.floor(NOW / 1000) - 600) })).status, 400);
    assert.equal((await call('POST', '/stripe/webhook', event, { 'Content-Type': 'application/json', 'Stripe-Signature': stripeSig(event) })).status, 200);
    assert.match((await call('GET', success.pathname + success.search)).data, /You're booked/);
    assert.deepEqual(sent.map((m) => m.channel).sort(), ['email', 'email', 'text']);
    const key = /\/r\/([\w-]+)/.exec(sent.find((m) => /receipt/.test(m.subject ?? '')).text)[1];
    const rc = await call('GET', `/r/${key}`);
    assert.equal(rc.status, 200);
    assert.match(rc.data, /Receipt 1001/);
    assert.match(rc.data, /Ola Berg/);
    assert.equal((await call('GET', '/r/aaaaaaaaaaaaaaaaaaaaaaaa')).status, 404);
    // STOP by text, signed by Twilio.
    const params = { From: '+12125550177', Body: 'STOP' };
    assert.equal((await call('POST', '/twilio/sms', new URLSearchParams(params).toString())).status, 403);
    assert.equal((await call('POST', '/twilio/sms', new URLSearchParams(params).toString(), { 'X-Twilio-Signature': sign('https://care.example/twilio/sms', params) })).status, 200);
    const st = (await call('GET', '/api/state')).data;
    assert.equal(st.clients[0].texts, false);
    // Notes are encrypted in the data file.
    await call('POST', `/api/appointments/${apptId}/note`, { note: 'Talked about the move.' });
    server.store.flush();
    const file = fs.readFileSync(path.join(dir, 'stillwater.json'), 'utf8');
    assert.ok(!file.includes('Talked about the move'));
    assert.ok(!file.includes('sk_test_abc123'));
    // Changes need the dashboard's header.
    assert.equal((await call('POST', '/api/settings', { practice: 'x' }, { 'X-Stillwater': '0' })).status, 403);
    assert.equal((await call('GET', '/app/')).status, 200);
    assert.equal((await call('GET', '/../data/stillwater.json')).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('a different secret is refused, so notes are never written with the wrong key', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillwater-'));
  const one = await createServer({ env: { STILLWATER_SECRET: 'first-secret-value' }, dataDir: dir, log: () => {}, now: () => NOW });
  const c = await one.sw.saveClient(null, { name: 'Test Person', email: 't@example.com', dx: 'Z00' });
  assert.ok(c.private);
  one.store.flush();
  await assert.rejects(() => createServer({ env: { STILLWATER_SECRET: 'another-secret-value' }, dataDir: dir, log: () => {}, now: () => NOW }), /can't read its data with this STILLWATER_SECRET/);
  const again = await createServer({ env: { STILLWATER_SECRET: 'first-secret-value' }, dataDir: dir, log: () => {}, now: () => NOW });
  assert.equal((await again.sw.clientFile(c.id)).private.dx, 'Z00');
});
