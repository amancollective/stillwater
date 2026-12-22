// Runs Stillwater.
//   /app/                        the dashboard: your week, clients, notes, payments, settings
//   /book                        your booking page
//   /r/<link>                    a receipt your client opens and prints
//   /stripe/webhook              where Stripe says a booking was paid (card payments)
//   /twilio/sms                  where Twilio sends texts clients reply with (for STOP)
// Settings:
//   PORT, HOST                   where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   STILLWATER_PASSWORD             the dashboard password (needed when not on your own computer)
//   STILLWATER_SECRET               encrypts your notes, client details and keys, and signs sign-ins. Keep it safe:
//                                without it, your notes can't be read.
//   STILLWATER_PUBLIC_URL           the https address of this server, for links in messages and for Twilio
//   STILLWATER_DATA_DIR             where everything is kept (default ./data)
//   STILLWATER_TRUST_PROXY          set to 1 behind a proxy such as Render's
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { Stillwater, dashboard } from './src/core.js';
import * as stripe from './src/stripe.js';
import * as pages from './src/pages.js';
import * as send from './src/send.js';
import { local } from './src/when.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';
const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const PUBLIC_CSP = "default-src 'none'; img-src 'self' data:; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'public.css', 'example.png', 'client.css'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: f = globalThis.fetch, sender } = {}) {
  const dir = dataDir ?? env.STILLWATER_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  const password = env.STILLWATER_PASSWORD || '';
  const trustProxy = env.STILLWATER_TRUST_PROXY === '1';
  const secret = loadSecret(env, dir);
  const auth = sessions(secret, { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const formLimit = limiter({ max: 20, windowMs: 60 * 60e3, now });
  const publicUrl = String(env.STILLWATER_PUBLIC_URL || '').replace(/\/$/, '');
  const sw = await Stillwater.create({ store, secret: secret.toString('base64'), now, publicUrl, send: sender ?? { email: send.email, text: (cfg, m) => send.text(cfg, m, f) }, payments: { checkout: (key, o) => stripe.checkout(key, o, f) }, log: (level, text) => { if (level !== 'ok') log(text); } });

  // Make sure the secret is the one the data was saved with, before anything new is written with another.
  const sample = store.data.appointments.find((a) => a.note)?.note ?? store.data.clients.find((c) => c.private)?.private ?? store.data.settings.payments.stripeKey ?? store.data.settings.mail.pass;
  if (sample) { try { await sw.open(sample); } catch { throw new Error('Stillwater can\'t read its data with this STILLWATER_SECRET. Use the secret your data was saved with (or, if you never set one, remove STILLWATER_SECRET so the one in the data folder is used).'); } }
  const json = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const html = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', 'Content-Security-Policy': PUBLIC_CSP }); res.end(body); };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readRaw(req, max) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError('That\'s too big.', 413); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  const readJson = async (req, max = 3e6) => { const t = (await readRaw(req, max)).toString('utf8'); try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); } };
  const readForm = async (req) => Object.fromEntries(new URLSearchParams((await readRaw(req, 20000)).toString('utf8')));

  const bookView = () => { const st = sw.settings; return { practice: st.practice, who: st.practitioner.name || st.practice, address: st.practitioner.address, policy: st.policy, video: st.video, takesCards: sw.takesCards(), tzName: st.hours.tz.replace(/_/g, ' ').split('/').pop() + ' time', types: sw.state().settings.types }; };
  const timesFor = (id) => sw.freeTimes(id).map((t) => { const l = local(t, sw.tz); return { at: t, date: l.date, day: new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: sw.tz }).format(new Date(t)), time: new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: sw.tz }).format(new Date(t)) }; });
  const holdView = (a) => ({ ...sw.apptView(a), key: a.key, holdLabel: new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: sw.tz }).format(new Date(a.holdUntil ?? 0)) });
  const byKey = (id, key) => { const a = sw.data.appointments.find((x) => x.id === id); return a && key && a.key.length === String(key).length && sameText(a.key, String(key)) ? a : null; };
  const redirect = (res, to) => { res.writeHead(303, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
  async function bookPage(req, res, url) {
    const v = bookView();
    if (req.method === 'GET' || req.method === 'HEAD') {
      const type = v.types.find((t) => t.id === url.searchParams.get('type'));
      return html(res, 200, pages.bookPage(v, type ? { type, times: timesFor(type.id) } : {}));
    }
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'GET, POST' }); return res.end(); }
    const form = await readForm(req);
    const type = v.types.find((t) => t.id === form.type);
    if (!type) return html(res, 400, pages.bookPage(v, { error: 'Choose the kind of session.' }));
    const again = (status, error) => html(res, status, pages.bookPage(v, { type, times: timesFor(type.id), values: form, error }));
    if (!formLimit.take(remoteOf(req))) return again(429, 'Too many tries from here. Wait an hour, or get in touch.');
    if (String(form.website ?? '').trim()) return again(400, 'Something went wrong. Please try again.');
    let a;
    try {
      if (!String(form.name ?? '').trim()) throw new InputError('Write your name.');
      const t = Number(form.at);
      if (!sw.freeTimes(type.id).includes(t)) throw new InputError('That time was just taken. Choose another.');
      const c = await sw.bookingClient({ name: form.name, email: form.email, phone: form.phone ?? '', texts: form.texts === 'yes' });
      a = await sw.book({ client: c.id, type: type.id, at: t }, { source: 'Booking page' });
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      return again(400, e.message);
    }
    if (a.status !== 'held') return html(res, 200, pages.booked(v, sw.apptView(a)));
    try { return redirect(res, await sw.checkout(a.id)); } catch (e) {
      a.status = 'expired'; sw.store.save();
      log(`Couldn't open a Stripe payment page: ${e.message}`);
      return again(502, 'Card payments aren\'t working just now, so nothing was booked or charged. Please try again later, or get in touch.');
    }
  }
  async function afterPay(req, res, url, kind) {
    const v = bookView();
    if (req.method === 'POST') { const f = await readForm(req); url.searchParams.set('a', f.a ?? ''); url.searchParams.set('k', f.k ?? ''); }
    const a = byKey(url.searchParams.get('a'), url.searchParams.get('k'));
    if (!a) return html(res, 404, pages.notFound(v.practice));
    if (kind === 'pay') {
      if (a.status !== 'held' || a.holdUntil < sw.now()) return html(res, 200, pages.booked(v, holdView(a), { state: a.paid ? 'booked' : 'gone' }));
      try { return redirect(res, await sw.checkout(a.id)); } catch (e) { log(`Couldn't open a Stripe payment page: ${e.message}`); return html(res, 502, pages.booked(v, holdView(a), { state: 'left' })); }
    }
    if (a.paid) return html(res, 200, pages.booked(v, sw.apptView(a)));
    if (a.status === 'held' && a.holdUntil > sw.now()) return html(res, 200, pages.booked(v, holdView(a), { state: kind === 'paid' ? 'paying' : 'left' }));
    return html(res, 200, pages.booked(v, holdView(a), { state: 'gone' }));
  }
  async function receipt(req, res, key) {
    try { return html(res, 200, pages.receiptPage(await sw.receipt(key))); } catch (e) { if (!(e instanceof InputError)) throw e; return html(res, 404, pages.notFound(sw.settings.practice)); }
  }
  async function stripeHook(req, res) {
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
    const raw = (await readRaw(req, 1e6)).toString('utf8');
    const secret = await sw.open(sw.settings.payments.webhookSecret).catch(() => '');
    const ev = await stripe.verifyEvent(secret, req.headers['stripe-signature'], raw, sw.now());
    if (!ev) { log('Turned away a webhook that wasn\'t signed with your Stripe signing secret.'); res.writeHead(400); return res.end(); }
    await sw.stripeEvent(ev);
    return json(res, 200, { received: true });
  }
  async function sms(req, res) {
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
    const p = await readForm(req);
    const token = await sw.open(sw.settings.twilio.token).catch(() => '');
    if (!publicUrl || !send.validTwilio(token, `${publicUrl}/twilio/sms`, p, req.headers['x-twilio-signature'])) { log('Turned away a text that wasn\'t signed by your Twilio account. Check STILLWATER_PUBLIC_URL matches the address in Twilio.'); res.writeHead(403); return res.end(); }
    sw.incomingText(p.From, p.Body);
    res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
    return res.end('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  }

  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-stillwater'] !== '1') return json(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return json(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return json(res, 401, { error: password ? 'That password isn\'t right.' : 'Set STILLWATER_PASSWORD to sign in from another device.' });
      return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return json(res, 401, { error: 'Please sign in.' });
    if (method !== 'GET' && req.headers['x-stillwater'] !== '1') return json(res, 403, { error: 'Changes must come from the dashboard.' });
    const body = method === 'GET' ? {} : await readJson(req);
    const r = await dashboard(sw, method, route, body);
    if (r) return json(res, r.status, r.data);
    return json(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let m;
    try {
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if (url.pathname === '/book' || url.pathname === '/book/') return await bookPage(req, res, url);
      if (url.pathname === '/book/pay') return await afterPay(req, res, url, 'pay');
      if (url.pathname === '/book/paid') return await afterPay(req, res, url, 'paid');
      if (url.pathname === '/book/cancel') return await afterPay(req, res, url, 'cancel');
      if ((m = url.pathname.match(/^\/r\/([A-Za-z0-9_-]{20,60})$/))) return await receipt(req, res, m[1]);
      if (url.pathname === '/stripe/webhook') return await stripeHook(req, res);
      if (url.pathname === '/twilio/sms') return await sms(req, res);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      json(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => store.flush());
  Object.assign(server, { store, sw, password });
  const timer = setInterval(() => sw.tick().catch((e) => log(e)), 60e3);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Stillwater is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No STILLWATER_PASSWORD set, so the dashboard only works from this computer.');
    if (!process.env.STILLWATER_PUBLIC_URL) console.log('  No STILLWATER_PUBLIC_URL set, so links in messages won\'t work.');
  });
  const stop = () => { server.store.flush(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
