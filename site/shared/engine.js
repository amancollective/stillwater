// Made from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods["crypto"] = (function () {
// Random ids, hashes, and sealing the Meta access tokens, with WebCrypto, so the same
// code runs in Node and in the browser demo.
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** A random id such as acc_k3j9x2m1q8w4. */
function newId(prefix, n = 12) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => ABC[b % 36]).join('');
}
/** A long random secret, as URL-safe base64. */
function newSecret(n = 32) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) { return hex(await subtle().digest('SHA-256', enc.encode(String(text)))); }

async function hmacHex(secret, text) {
  const key = await subtle().importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await subtle().sign('HMAC', key, enc.encode(String(text))));
}

const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Seals and opens account secrets (mail and Twilio passwords) with AES-256-GCM. */
async function sealer(secret) {
  const raw = await subtle().digest('SHA-256', enc.encode(`stillwater-tokens:${secret}`));
  const key = await subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    async seal(obj) {
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
      return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
    },
    async open(sealed) {
      const [v, iv, ct] = String(sealed ?? '').split('.');
      if (v !== 'v1') throw new Error('This token is in a format Stillwater doesn\'t know.');
      try {
        const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
        return JSON.parse(new TextDecoder().decode(pt));
      } catch { throw new Error('Stillwater couldn\'t open a saved token. Was STILLWATER_SECRET changed?'); }
    },
  };
}

return { newId, newSecret, sha256Hex, hmacHex, sealer };
})();
mods["http"] = (function () {
// JSON (or text) over HTTP for Twilio and your calendar: waits and tries again when a platform
// says to slow down, and turns errors into plain words.

class SourceError extends Error {
  constructor(message, { status = 502, code = 'SOURCE', retryable = false } = {}) { super(message); this.status = status; this.code = code; this.retryable = retryable; }
}

async function request(f, url, { method = 'GET', headers = {}, body, label = 'The platform', tries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), explain = () => '', raw = false } = {}) {
  for (let i = 0; ; i++) {
    let res;
    try { res = await f(url, { method, headers, body }); } catch (e) {
      if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; }
      throw new SourceError(`Couldn't reach ${label}: ${e.message}`, { code: 'NETWORK', retryable: true });
    }
    if ((res.status === 429 || res.status === 503) && i < tries - 1) {
      await sleep(Math.min(Number(res.headers.get('retry-after')) || 2 ** i * 2, 60) * 1000);
      continue;
    }
    const text = await res.text();
    if (raw && res.ok) return text;
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.ok) return data;
    const err = Array.isArray(data) ? data[0]?.error : data?.error;
    const msg = (typeof err === 'string' ? err : err?.message) ?? data?.error_description ?? '';
    const own = explain(res.status, data, msg);
    if (own) throw new SourceError(own, { status: res.status === 401 ? 401 : 502, code: res.status === 401 ? 'AUTH' : 'SOURCE' });
    if (res.status === 401) throw new SourceError(`${label} didn't accept the sign-in. Connect it again under Connections.`, { status: 401, code: 'AUTH' });
    throw new SourceError(`${label} said: ${res.status}${msg ? ` ${msg}` : ''}`, { retryable: res.status >= 500 });
  }
}

return { SourceError, request };
})();
mods["store"] = (function () {
// Your practice, clients, appointments, payments and private notes, kept in one JSON file (or
// in memory, for the demo). Notes and client details you mark private are kept encrypted.

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const defaultSettings = () => ({
  practice: 'Your practice', practitioner: { name: '', credentials: '', license: '', npi: '', taxId: '', address: '', phone: '' },
  email: '', currency: 'USD',
  hours: { tz: 'America/New_York', days: [1, 2, 3, 4], from: '09:00', to: '17:00', step: 60, buffer: 10, noticeHours: 24, horizonDays: 28 },
  types: [{ id: 'ty_session', name: 'Session', minutes: 50, fee: 14000, online: false, code: '90834' }],
  video: '', policy: 'Please give 24 hours\' notice to cancel or move a session.',
  payments: { mode: 'none', stripeKey: null, webhookSecret: null },
  reminders: { hoursBefore: 24, email: true, text: false },
  receipts: { superbill: false },
  mail: { host: '', port: 587, user: '', pass: null, from: '' },
  twilio: { sid: '', token: null, from: '' },
});

class Store {
  constructor({ now = () => Date.now(), persist = null } = {}) {
    this.now = now;
    this.persist = persist;
    const saved = persist?.load() ?? null;
    this.data = { version: 1, settings: defaultSettings(), clients: [], appointments: [], messages: [], logs: [], receiptNumber: 1000, ...(saved ?? {}) };
  }
  save() { this.persist?.save(this.data); }
  iso(ms = this.now()) { return new Date(ms).toISOString(); }
  get settings() { return this.data.settings; }
  find(kind, id, what) { const x = this.data[kind].find((y) => y.id === id); if (!x) throw new InputError(`That ${what} isn't here any more.`, 404); return x; }
  client(id) { return this.find('clients', id, 'client'); }
  appt(id) { return this.find('appointments', id, 'appointment'); }
  log(level, text) {
    this.data.logs.unshift({ at: this.iso(), level, text: String(text).slice(0, 500) });
    if (this.data.logs.length > 500) this.data.logs.length = 500;
    this.save();
  }
}

/** Keeps the store in stillwater.json in a folder. Writes are gathered for a second. */
async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'stillwater.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; clearTimeout(timer); timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
  } });
  store.flush = flush;
  return store;
}

return { InputError, defaultSettings, Store, fileStore };
})();
mods["when"] = (function () {
// Dates and times in a time zone: yours, or the person you're calling.

const fmts = new Map();
function fmt(tz) {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }));
  return fmts.get(tz);
}
function validZone(tz) { try { fmt(tz); return true; } catch { return false; } }
/** The wall clock in a time zone. */
function local(ms, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, hour: +p.hour, minute: +p.minute, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
/** The moment a wall-clock date and time happens in a time zone. */
function at(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const l = local(guess, tz);
    const [ly, lm, ld] = l.date.split('-').map(Number);
    const [lh, lmi] = l.time.split(':').map(Number);
    guess += want - Date.UTC(ly, lm - 1, ld, lh, lmi);
  }
  return guess;
}
const addDays = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The Monday of the week a date is in. */
function monday(date) { const wd = new Date(`${date}T12:00:00Z`).getUTCDay(); return addDays(date, wd === 0 ? -6 : 1 - wd); }
/** "Tue 8:00 AM" in a time zone. */
function label(ms, tz, { long = false } = {}) {
  const o = long ? { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz } : { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz };
  return new Intl.DateTimeFormat('en-US', o).format(new Date(ms)).replace(',', '');
}

return { validZone, local, at, addDays, monday, label };
})();
mods["contacts"] = (function () {
// Cleaning contact details, and reading a CSV of clients.

const cleanEmail = (s) => {
  const v = String(s ?? '').trim().toLowerCase();
  if (!v) return '';
  return /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/.test(v) && v.length <= 200 ? v : null;
};

/** Phone numbers as +15551234567. A number without a country code gets the default one. */
function cleanPhone(s, country = '1') {
  const raw = String(s ?? '').trim();
  if (!raw) return '';
  const digits = raw.replace(/[^\d]/g, '');
  if (raw.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (country === '1' && digits.length === 10) return `+1${digits}`;
  if (country === '1' && digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits.length >= 8 && digits.length <= 15 ? `+${country}${digits.replace(/^0/, '')}` : null;
}

const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';

/** Rows from CSV text, as objects keyed by the header row (lower case). Handles quotes. */
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const data = rows.filter((r) => r.some((x) => x.trim()));
  if (!data.length) return [];
  const head = data[0].map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  return data.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

/** Pulls the usual columns out of a CSV row, whatever the export called them. */
function fromRow(r) {
  const pick = (...keys) => { for (const k of keys) if (r[k]) return r[k]; return ''; };
  const name = pick('name', 'full_name', 'contact', 'contact_name') || [pick('first_name', 'firstname', 'first'), pick('last_name', 'lastname', 'last')].filter(Boolean).join(' ');
  return { name, email: pick('email', 'email_address', 'e_mail'), phone: pick('phone', 'phone_number', 'mobile', 'cell'), company: pick('company', 'business', 'organization', 'organisation'), notes: pick('notes', 'note', 'message') };
}

return { cleanEmail, cleanPhone, firstName, parseCsv, fromRow };
})();
mods["core"] = (function () {
// Stillwater: your hours and session types, the booking page, card payments through Stripe,
// receipts (with the details insurers ask for, if you want them), reminders, and each client's
// private file with their sessions and your notes. Notes and private details are encrypted
// before they're saved. Also the dashboard's routes, shared by the server and the demo.
const { newId, newSecret, sealer } = mods["crypto"];
const { InputError } = mods["store"];
const { local, at, label, validZone, addDays } = mods["when"];
const { cleanEmail, cleanPhone, firstName } = mods["contacts"];

const clean = (s, max = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanBlock = (s, max = 20000) => String(s ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const HOUR = 3600e3, DAY = 864e5;
const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const hm = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const cents = (v) => { const n = Math.round(Number(String(v ?? '').replace(/[^\d.-]/g, '')) * 100); return Number.isFinite(n) ? n : NaN; };
const initials = (name) => String(name ?? '').trim().split(/\s+/).map((w) => w[0]?.toUpperCase() ?? '').slice(0, 2).join('');
const STATUSES = { held: 'Waiting for payment', booked: 'Booked', done: 'Done', canceled: 'Cancelled', noshow: 'Didn\'t come', expired: 'Not paid in time' };
const ACTIVE = ['held', 'booked'];

class Stillwater {
  constructor({ store, now = () => Date.now(), log = () => {}, publicUrl = '', send = null, payments = null, demo = false }) {
    Object.assign(this, { store, now, logger: log, publicUrl: publicUrl.replace(/\/$/, ''), sender: send, payments, demo });
  }
  static async create(opts) { const s = new Stillwater(opts); s.box = await sealer(opts.secret); return s; }
  get settings() { return this.store.settings; }
  get data() { return this.store.data; }
  get tz() { return this.settings.hours.tz; }
  log(level, text) { this.store.log(level, text); this.logger(level, text); }
  async open(sealed) { return sealed ? (await this.box.open(sealed)).v : null; }
  async seal(v) { return this.box.seal({ v }); }
  money(c) { return new Intl.NumberFormat('en-US', { style: 'currency', currency: this.settings.currency, minimumFractionDigits: c % 100 ? 2 : 0 }).format(c / 100); }
  when(ms, long = false) { return label(ms, this.tz, { long }); }
  type(id) { const t = this.settings.types.find((x) => x.id === id); if (!t) throw new InputError('That session type isn\'t here any more.', 404); return t; }

  /* ------------------------------------------------------------ settings */
  async saveSettings(b) {
    const s = this.settings;
    if ('practice' in b) s.practice = clean(b.practice, 80) || 'Your practice';
    if (b.practitioner) { const p = b.practitioner; s.practitioner = { name: clean(p.name ?? s.practitioner.name, 80), credentials: clean(p.credentials ?? s.practitioner.credentials, 60), license: clean(p.license ?? s.practitioner.license, 60), npi: clean(p.npi ?? s.practitioner.npi, 20), taxId: clean(p.taxId ?? s.practitioner.taxId, 20), address: clean(p.address ?? s.practitioner.address, 200), phone: clean(p.phone ?? s.practitioner.phone, 30) }; if (s.practitioner.npi && !/^\d{10}$/.test(s.practitioner.npi)) throw new InputError('An NPI has 10 digits.'); }
    if ('email' in b) { const e = cleanEmail(b.email); if (e === null) throw new InputError('That email address doesn\'t look right.'); s.email = e; }
    if ('currency' in b) { if (!/^[A-Z]{3}$/.test(b.currency)) throw new InputError('Write the currency as a three-letter code, like USD.'); s.currency = b.currency; }
    if (b.hours) {
      const h = { ...s.hours, ...b.hours };
      if (!validZone(h.tz)) throw new InputError(`"${h.tz}" isn't a time zone. Use one like America/New_York or Europe/London.`);
      if (!TIME.test(h.from) || !TIME.test(h.to) || h.from >= h.to) throw new InputError('Choose your hours, with the start before the end.');
      h.days = [...new Set((h.days ?? []).map(Number))].filter((d) => d >= 0 && d <= 6).sort();
      if (!h.days.length) throw new InputError('Choose at least one day.');
      h.breaks = (h.breaks ?? []).filter((x) => x && x.from && x.to).map((x) => { if (!TIME.test(x.from) || !TIME.test(x.to) || x.from >= x.to) throw new InputError('Write each break as a start and an end time.'); return { from: x.from, to: x.to }; });
      for (const [k, lo, hi] of [['step', 15, 120], ['buffer', 0, 60], ['noticeHours', 0, 168], ['horizonDays', 1, 120]]) { const n = Number(h[k]); if (!(n >= lo && n <= hi)) throw new InputError(`Choose a number from ${lo} to ${hi}.`); h[k] = n; }
      s.hours = h;
    }
    if (b.types) {
      const list = b.types.map((t) => {
        const x = { id: t.id || newId('ty_'), name: clean(t.name, 60), minutes: Math.round(Number(t.minutes)), fee: t.fee === '' || t.fee == null ? 0 : cents(t.fee), online: Boolean(t.online), code: clean(t.code, 10) };
        if (!x.name) throw new InputError('Give each session type a name.');
        if (!(x.minutes >= 15 && x.minutes <= 240)) throw new InputError('Sessions last from 15 minutes to 4 hours.');
        if (!(x.fee >= 0)) throw new InputError('Write each fee as a number, like 140.');
        return x;
      });
      if (!list.length) throw new InputError('Keep at least one session type.');
      s.types = list;
    }
    if ('video' in b) { const v = clean(b.video, 300); if (v && !/^https:\/\//.test(v)) throw new InputError('Paste your video room link, starting with https://.'); s.video = v; }
    if ('policy' in b) s.policy = cleanBlock(b.policy, 600);
    if (b.payments) {
      const p = b.payments;
      if ('mode' in p) { if (!['stripe', 'none'].includes(p.mode)) throw new InputError('Choose how clients pay.'); s.payments.mode = p.mode; }
      if (p.stripeKey) { if (!/^(sk|rk)_(live|test)_[A-Za-z0-9]+$/.test(String(p.stripeKey).trim())) throw new InputError('Paste your Stripe secret key or restricted key. It starts with sk_ or rk_.'); s.payments.stripeKey = await this.seal(String(p.stripeKey).trim()); }
      if (p.webhookSecret) { if (!/^whsec_[A-Za-z0-9]+$/.test(String(p.webhookSecret).trim())) throw new InputError('Paste the webhook signing secret. It starts with whsec_.'); s.payments.webhookSecret = await this.seal(String(p.webhookSecret).trim()); }
      if (s.payments.mode === 'stripe' && !this.demo && !(s.payments.stripeKey && s.payments.webhookSecret)) throw new InputError('Add your Stripe secret key and webhook signing secret to take card payments.');
    }
    if (b.reminders) { const r = { ...s.reminders, ...b.reminders }; s.reminders = { hoursBefore: Math.max(2, Math.min(72, Math.round(Number(r.hoursBefore) || 24))), email: Boolean(r.email), text: Boolean(r.text) }; }
    if (b.receipts) s.receipts = { superbill: Boolean(b.receipts.superbill) };
    if (b.mail) {
      const m = b.mail;
      const from = clean(m.from ?? s.mail.from, 200);
      if (from && !/^[^<>]*<?[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}>?$/i.test(from)) throw new InputError('Write the from address like "Dana Whitfield <dana@whitfield.example>".');
      const port = Number(m.port ?? s.mail.port);
      if (![25, 465, 587, 2525].includes(port)) throw new InputError('Use port 465 or 587 (or 25 or 2525 if your provider says so).');
      s.mail = { ...s.mail, host: clean(m.host ?? s.mail.host, 200), port, user: clean(m.user ?? s.mail.user, 200), from };
      if (m.pass) s.mail.pass = await this.seal(String(m.pass));
    }
    if (b.twilio) {
      const t = b.twilio;
      const sid = clean(t.sid ?? s.twilio.sid, 64);
      if (sid && !/^AC[0-9a-f]{32}$/i.test(sid)) throw new InputError('Your Twilio account SID starts with AC and has 34 characters.');
      const from = clean(t.from ?? s.twilio.from, 40);
      if (from && !/^(\+\d{8,15}|MG[0-9a-f]{32})$/i.test(from)) throw new InputError('Write the from number like +14165550100, or paste a messaging service SID.');
      s.twilio = { ...s.twilio, sid, from };
      if (t.token) s.twilio.token = await this.seal(String(t.token).trim());
    }
    this.store.save();
  }
  mailReady() { const m = this.settings.mail; return this.demo || Boolean(m.host && m.from && m.user && m.pass); }
  textReady() { const t = this.settings.twilio; return this.demo || Boolean(t.sid && t.token && t.from); }
  takesCards() { const p = this.settings.payments; return p.mode === 'stripe' && (this.demo || Boolean(p.stripeKey && p.webhookSecret)); }

  /* ------------------------------------------------------------ clients */
  /** A client. Name, email and phone are kept as they are, for messages; date of birth, address, diagnosis code and your notes about them are encrypted. */
  async saveClient(id, b) {
    const c = id ? this.store.client(id) : { id: newId('cl_'), texts: false, archived: false, createdAt: this.store.iso(), private: null };
    if ('name' in b || !id) { c.name = clean(b.name, 80); if (!c.name) throw new InputError('Write their name.'); }
    if ('email' in b) { const e = cleanEmail(b.email); if (e === null) throw new InputError('That email address doesn\'t look right.'); c.email = e; }
    if ('phone' in b) { const p = cleanPhone(b.phone); if (p === null) throw new InputError('That phone number doesn\'t look right.'); c.phone = p; }
    if ('texts' in b) c.texts = Boolean(b.texts) && Boolean(c.phone);
    if ('archived' in b) c.archived = Boolean(b.archived);
    if (['dob', 'address', 'dx', 'about'].some((k) => k in b)) {
      const p = (await this.open(c.private)) ?? {};
      if ('dob' in b) { const d = String(b.dob ?? '').trim(); if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new InputError('Write the date of birth as a date.'); p.dob = d; }
      if ('address' in b) p.address = clean(b.address, 200);
      if ('dx' in b) p.dx = clean(b.dx, 60);
      if ('about' in b) p.about = cleanBlock(b.about, 5000);
      c.private = await this.seal(p);
    }
    if (!c.email && !c.phone) throw new InputError('Add an email address or a phone number, so you can reach them.');
    if (!id) { this.data.clients.push(c); this.log('ok', `Added ${initials(c.name)} as a client.`); }
    this.store.save();
    return c;
  }
  /** Someone booking from the booking page: the client with that email if there is one, or a new client. */
  async bookingClient({ name, email, phone, texts }) {
    const e = cleanEmail(email);
    if (!e) throw new InputError('Write your email, so we can send your confirmation.');
    const found = this.data.clients.find((c) => c.email === e && !c.archived);
    if (found) {
      const p = cleanPhone(phone);
      if (p && !found.phone) found.phone = p;
      if (texts && found.phone && (!p || p === found.phone)) found.texts = true;
      this.store.save();
      return found;
    }
    return this.saveClient(null, { name, email: e, phone: phone ?? '', texts: Boolean(texts) });
  }
  /** A client's whole file, with private details and notes opened. Only for the dashboard. */
  async clientFile(id) {
    const c = this.store.client(id);
    const appts = this.data.appointments.filter((a) => a.client === c.id).sort((a, b) => b.at - a.at);
    const out = [];
    for (const a of appts) out.push({ ...this.apptView(a), note: (await this.open(a.note)) ?? '' });
    return { ...c, private: (await this.open(c.private)) ?? { dob: '', address: '', dx: '', about: '' }, appointments: out };
  }

  /* ------------------------------------------------------------ times and appointments */
  busy(except = null) { return this.data.appointments.filter((a) => ACTIVE.includes(a.status) && a.id !== except && !(a.status === 'held' && a.holdUntil < this.now())); }
  /** Whether a session can start then: one of your days, inside your hours and outside breaks, with time to breathe either side. */
  isFree(typeId, ms, except = null, { notice = true } = {}) {
    const h = this.settings.hours, t = this.type(typeId), l = local(ms, h.tz);
    const start = mins(l.time), end = start + t.minutes;
    if (!h.days.includes(l.weekday) || start < mins(h.from) || end > mins(h.to)) return false;
    if ((h.breaks ?? []).some((b) => start < mins(b.to) && end > mins(b.from))) return false;
    if (notice ? ms < this.now() + h.noticeHours * HOUR : ms < this.now()) return false;
    const pad = h.buffer * 60e3, endMs = ms + t.minutes * 60e3;
    return !this.busy(except).some((a) => ms < a.at + a.minutes * 60e3 + pad && endMs + pad > a.at);
  }
  freeTimes(typeId, { except = null } = {}) {
    const h = this.settings.hours, t = this.type(typeId), out = [];
    const today = local(this.now(), h.tz).date;
    for (let i = 0; i <= h.horizonDays; i++) {
      const date = addDays(today, i);
      for (let m = mins(h.from); m + t.minutes <= mins(h.to); m += h.step) { const ms = at(date, hm(m), h.tz); if (this.isFree(typeId, ms, except)) out.push(ms); }
    }
    return out;
  }
  /** Books a session. From the booking page with card payments on, it's held for 30 minutes until paid. */
  async book(b, { source = 'You', check = true, confirm = true } = {}) {
    const c = this.store.client(b.client);
    const t = this.type(b.type);
    const ms = Number(b.at);
    if (!Number.isFinite(ms)) throw new InputError('Choose a time.');
    if (check && !this.isFree(t.id, ms, null, { notice: source === 'Booking page' })) throw new InputError('That time isn\'t free. Choose another.', 409);
    const fee = Number.isInteger(b.feeCents) ? b.feeCents : b.fee === undefined || b.fee === '' ? t.fee : cents(b.fee);
    if (!(fee >= 0)) throw new InputError('Write the fee as a number.');
    const pay = source === 'Booking page' && this.takesCards() && fee > 0;
    const a = { id: newId('ap_'), key: newSecret(20), client: c.id, type: t.id, typeName: t.name, code: t.code, online: t.online, at: ms, minutes: t.minutes, fee, status: pay ? 'held' : 'booked', holdUntil: pay ? this.now() + 30 * 60e3 : null, paid: null, note: null, noteDone: false, reminded: false, source, createdAt: this.store.iso() };
    this.data.appointments.push(a);
    this.store.save();
    if (!pay && confirm) await this.notify(c, 'booked', a);
    this.log('ok', `${initials(c.name)}: ${t.name.toLowerCase()} ${pay ? 'held until paid' : 'booked'}, ${this.when(ms)}${source !== 'You' ? ` (from your ${source.toLowerCase()})` : ''}.`);
    return a;
  }
  /** The Stripe payment page for a held booking. Stripe wants at least 30 minutes on a payment page, so the hold grows to match. */
  async checkout(id) {
    const a = this.store.appt(id);
    if (a.status !== 'held') throw new InputError('This booking isn\'t waiting for payment.', 409);
    const c = this.store.client(a.client), s = this.settings;
    const who = s.practitioner.name || s.practice;
    a.holdUntil = Math.max(a.holdUntil, this.now() + 31 * 60e3);
    const r = await this.payments.checkout(await this.open(s.payments.stripeKey), { amount: a.fee, currency: s.currency, name: `${a.typeName} with ${who}, ${this.when(a.at)}`, email: c.email, reference: a.id, successUrl: `${this.publicUrl}/book/paid?a=${a.id}&k=${a.key}`, cancelUrl: `${this.publicUrl}/book/cancel?a=${a.id}&k=${a.key}`, expiresAt: a.holdUntil });
    a.checkouts = [...(a.checkouts ?? []), r.id];
    this.store.save();
    return r.url;
  }
  /** A verified event from Stripe. */
  async stripeEvent(ev) {
    const o = ev?.data?.object ?? {};
    const a = this.data.appointments.find((x) => x.id === (o.metadata?.appointment ?? o.client_reference_id) && (x.checkouts ?? []).includes(o.id));
    if (!a) return false;
    if (ev.type === 'checkout.session.completed' && o.payment_status === 'paid') {
      if (a.paid?.ref === (o.payment_intent ?? o.id)) return false; // Stripe sent it twice.
      if (a.paid) {
        a.extraPayments = [...(a.extraPayments ?? []), { at: this.store.iso(), amount: o.amount_total, ref: o.payment_intent ?? o.id }];
        this.store.save();
        this.log('warn', `${initials(this.store.client(a.client).name)} paid twice for ${this.when(a.at)} (two payment pages were open). Refund ${this.money(o.amount_total)} in your Stripe dashboard.`);
        return true;
      }
      await this.paid(a.id, { method: 'card', amount: o.amount_total, ref: o.payment_intent ?? o.id });
      return true;
    }
    if (ev.type === 'checkout.session.expired' && a.status === 'held' && a.checkouts.at(-1) === o.id) { a.status = 'expired'; this.store.save(); return true; }
    return false;
  }
  /** A payment: by card through Stripe, or cash, cheque or anything else you mark. A receipt goes out. */
  async paid(id, { method = 'other', amount, ref = '', send = true } = {}) {
    const a = this.store.appt(id);
    if (a.paid) throw new InputError('This session is paid already.', 409);
    if (['canceled', 'expired'].includes(a.status) && method === 'card') { a.status = 'booked'; this.log('warn', `A card payment came in for a booking that had lapsed, so it was booked again. Check ${this.when(a.at)} is still free.`); }
    const amt = amount === undefined || amount === '' ? a.fee : typeof amount === 'number' && method === 'card' ? amount : cents(amount);
    if (!(amt >= 0)) throw new InputError('Write the amount as a number.');
    a.paid = { at: this.store.iso(), amount: amt, method, ref: clean(ref, 120), receipt: ++this.data.receiptNumber };
    if (a.status === 'held') { a.status = 'booked'; a.holdUntil = null; }
    this.store.save();
    const c = this.store.client(a.client);
    this.log('ok', `${initials(c.name)}: ${this.money(amt)} received (${method}).`);
    if (method === 'card') await this.notify(c, 'booked', a);
    if (send) await this.notify(c, 'receipt', a, { text: false });
    return a;
  }
  async move(id, b) {
    const a = this.store.appt(id);
    if (a.status !== 'booked') throw new InputError('Only a booked session can be moved.');
    const ms = Number(b.at);
    if (!b.force && !this.isFree(a.type, ms, a.id, { notice: false })) throw new InputError('That time isn\'t free. Choose another.', 409);
    a.at = ms; a.reminded = false;
    this.store.save();
    if (b.tell !== false) await this.notify(this.store.client(a.client), 'moved', a);
  }
  async cancel(id, { tell = true, noshow = false } = {}) {
    const a = this.store.appt(id);
    if (!ACTIVE.includes(a.status)) throw new InputError('This session isn\'t coming up.');
    a.status = noshow ? 'noshow' : 'canceled';
    this.store.save();
    if (tell && !noshow) await this.notify(this.store.client(a.client), 'canceled', a);
    return a;
  }
  /** Your note for a session. Saved encrypted; only you see it. */
  async saveNote(id, text) {
    const a = this.store.appt(id);
    const t = cleanBlock(text, 20000);
    a.note = t ? await this.seal(t) : null;
    a.noteDone = Boolean(t);
    if (t && a.status === 'booked' && a.at < this.now()) a.status = 'done';
    this.store.save();
  }
  sessionNumber(a) { return this.data.appointments.filter((x) => x.client === a.client && ['booked', 'done', 'noshow'].includes(x.status) && x.at <= a.at).length; }

  /* ------------------------------------------------------------ messages */
  words(kind, c, a) {
    const s = this.settings, who = s.practitioner.name || s.practice, first = firstName(c.name);
    const where = a.online ? (s.video ? ` Join here: ${s.video}` : ' It\'s online; the link will follow.') : s.practitioner.address ? ` At ${s.practitioner.address}.` : '';
    switch (kind) {
      case 'booked': return { subject: `Booked: ${this.when(a.at)} with ${who}`, text: `Hi ${first}, your appointment with ${who} is booked for ${this.when(a.at, true)}.${where}${s.policy ? ` ${s.policy}` : ''}` };
      case 'moved': return { subject: `Moved: ${this.when(a.at)} with ${who}`, text: `Hi ${first}, your appointment with ${who} is now on ${this.when(a.at, true)}.${where}` };
      case 'canceled': return { subject: `Cancelled: ${this.when(a.at)} with ${who}`, text: `Hi ${first}, your appointment with ${who} on ${this.when(a.at, true)} is cancelled.` };
      case 'reminder': return { subject: `Reminder: ${this.when(a.at)} with ${who}`, text: `Hi ${first}, a reminder of your appointment with ${who} on ${this.when(a.at, true)}.${where}` };
      case 'receipt': return { subject: `Your receipt from ${s.practice}`, text: `Hi ${first}, thank you. Your receipt for ${this.money(a.paid.amount)} is here: ${this.publicUrl}/r/${a.key}` };
      default: throw new Error(`No words for ${kind}`);
    }
  }
  /** Email, and a text where they agreed. Messages say when and where, never why. */
  async notify(c, kind, a, { email = true, text = true } = {}) {
    const w = this.words(kind, c, a);
    let n = 0;
    const record = (channel, status, error) => { this.data.messages.unshift({ id: newId('ms_'), at: this.store.iso(), client: c.id, appointment: a.id, kind, channel, status, error: error ?? null }); if (this.data.messages.length > 5000) this.data.messages.length = 5000; };
    if (email && c.email && this.mailReady()) {
      try { if (!this.demo) { const m = this.settings.mail; await this.sender.email({ host: m.host, port: m.port, user: m.user, pass: await this.open(m.pass) }, { from: m.from, to: c.email, replyTo: this.settings.email, subject: w.subject, text: w.text, id: newId('m_') }); } record('email', 'sent'); n++; } catch (e) { record('email', 'failed', e.message); this.log('warn', `Couldn't email ${initials(c.name)}: ${e.message}`); }
    }
    if (text && kind !== 'receipt' && c.phone && c.texts && this.textReady()) {
      try { if (!this.demo) { const t = this.settings.twilio; await this.sender.text({ sid: t.sid, token: await this.open(t.token), from: t.from }, { to: c.phone, body: w.text }); } record('text', 'sent'); n++; } catch (e) { record('text', 'failed', e.message); this.log('warn', `Couldn't text ${initials(c.name)}: ${e.message}`); }
    }
    this.store.save();
    return n;
  }
  incomingText(from, body) {
    const p = cleanPhone(from), c = this.data.clients.find((x) => x.phone === p);
    if (!c) return;
    const word = String(body ?? '').trim().toUpperCase();
    if (/^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT|OPTOUT|REVOKE)$/.test(word)) { c.texts = false; this.log('ok', `${initials(c.name)} replied ${word}, so Stillwater won't text them.`); }
    else if (/^(START|UNSTOP)$/.test(word)) { c.texts = true; this.log('ok', `${initials(c.name)} replied START, so texts are back on.`); }
    else this.log('ok', `${initials(c.name)} replied to a text. Replies aren't kept here; check your phone or Twilio.`);
    this.store.save();
  }
  /** Every minute: reminders before sessions, and bookings not paid in time are let go. */
  async tick() {
    const r = { reminders: 0, expired: 0 };
    const s = this.settings, t = this.now();
    for (const a of this.data.appointments.filter((x) => x.status === 'held' && x.holdUntil < t)) { a.status = 'expired'; r.expired++; }
    for (const a of this.data.appointments.filter((x) => x.status === 'booked' && !x.reminded && x.at > t && x.at - t <= s.reminders.hoursBefore * HOUR)) {
      a.reminded = this.store.iso();
      if (Date.parse(a.createdAt) > a.at - s.reminders.hoursBefore * HOUR) continue; // Booked inside the window: the confirmation was the reminder.
      r.reminders += await this.notify(this.store.client(a.client), 'reminder', a, { email: s.reminders.email, text: s.reminders.text });
    }
    this.store.save();
    return r;
  }

  /* ------------------------------------------------------------ views */
  apptView(a) {
    const c = this.data.clients.find((x) => x.id === a.client);
    return { id: a.id, client: a.client, name: c?.name ?? '', initials: initials(c?.name), typeName: a.typeName, code: a.code, online: a.online, at: a.at, minutes: a.minutes, fee: a.fee, feeMoney: this.money(a.fee), status: a.status, paid: a.paid ? { ...a.paid, money: this.money(a.paid.amount) } : null, noteDone: a.noteDone, reminded: a.reminded, source: a.source, number: this.sessionNumber(a), when: this.when(a.at), whenLong: this.when(a.at, true), date: local(a.at, this.tz).date, time: local(a.at, this.tz).time, receiptUrl: a.paid ? `${this.publicUrl}/r/${a.key}` : null };
  }
  /** The receipt a client opens from their link: a printable page. */
  async receipt(key) {
    const a = this.data.appointments.find((x) => x.key === key && x.paid);
    if (!key || !a) throw new InputError('This receipt link isn\'t working.', 404);
    const c = this.store.client(a.client), s = this.settings, p = (await this.open(c.private)) ?? {};
    const sb = s.receipts.superbill;
    return { number: a.paid.receipt, practice: s.practice, practitioner: s.practitioner, client: c.name, dob: sb ? p.dob : '', dx: sb ? p.dx : '', code: sb ? a.code : '', superbill: sb, service: a.typeName, minutes: a.minutes, date: new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: this.tz }).format(new Date(a.at)), fee: this.money(a.fee), amount: this.money(a.paid.amount), paidOn: new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: this.tz }).format(new Date(Date.parse(a.paid.at))), method: { card: 'Card', cash: 'Cash', cheque: 'Cheque', other: 'Other' }[a.paid.method] ?? 'Other', online: a.online };
  }
  state() {
    const s = this.settings, t = this.now(), today = local(t, this.tz).date;
    const monthStart = at(`${today.slice(0, 8)}01`, '00:00', this.tz);
    const appts = this.data.appointments.filter((a) => a.at > t - 60 * DAY || ACTIVE.includes(a.status)).sort((a, b) => a.at - b.at).map((a) => this.apptView(a));
    const todays = appts.filter((a) => a.date === today && ['booked', 'done', 'held'].includes(a.status));
    const paidMonth = this.data.appointments.filter((a) => a.paid && Date.parse(a.paid.at) >= monthStart);
    return {
      demo: this.demo, now: t, today, statuses: STATUSES, publicUrl: this.publicUrl, bookingUrl: `${this.publicUrl}/book`, takesCards: this.takesCards(), mailReady: this.mailReady(), textReady: this.textReady(),
      settings: { ...s, payments: { mode: s.payments.mode, keySet: Boolean(s.payments.stripeKey), secretSet: Boolean(s.payments.webhookSecret) }, mail: { host: s.mail.host, port: s.mail.port, user: s.mail.user, from: s.mail.from, passSet: Boolean(s.mail.pass) }, twilio: { sid: s.twilio.sid, from: s.twilio.from, tokenSet: Boolean(s.twilio.token) }, types: s.types.map((x) => ({ ...x, feeMoney: this.money(x.fee) })) },
      appointments: appts,
      todayCounts: { sessions: todays.length, paid: todays.filter((a) => a.paid).length, notes: appts.filter((a) => ['booked', 'done'].includes(a.status) && a.at < t && !a.noteDone).length },
      month: { received: this.money(paidMonth.reduce((x, a) => x + a.paid.amount, 0)), sessions: paidMonth.length, unpaid: this.data.appointments.filter((a) => ['booked', 'done'].includes(a.status) && !a.paid && a.at < t).length },
      clients: this.data.clients.map((c) => { const mine = this.data.appointments.filter((a) => a.client === c.id); const next = mine.filter((a) => a.status === 'booked' && a.at > t).sort((a, b) => a.at - b.at)[0]; return { id: c.id, name: c.name, initials: initials(c.name), email: c.email, phone: c.phone, texts: c.texts, archived: c.archived, sessions: mine.filter((a) => ['booked', 'done'].includes(a.status) && a.at <= t).length, next: next ? this.when(next.at) : null, unpaid: mine.filter((a) => ['booked', 'done'].includes(a.status) && !a.paid && a.at < t).length }; }),
      payments: this.data.appointments.filter((a) => a.paid).sort((a, b) => Date.parse(b.paid.at) - Date.parse(a.paid.at)).slice(0, 200).map((a) => ({ ...this.apptView(a) })),
      messages: this.data.messages.slice(0, 200).map((m) => ({ ...m, initials: initials(this.data.clients.find((c) => c.id === m.client)?.name) })),
      logs: this.data.logs.slice(0, 200),
    };
  }
}

/** The dashboard's routes. */
async function dashboard(w, method, path, body = {}) {
  let m;
  const ok = (data, status = 200) => ({ status, data });
  const st = (extra = {}) => ok({ ...w.state(), ...extra });
  if (body && body.date && body.time && !Number.isFinite(Number(body.at ?? NaN))) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date) || !TIME.test(body.time)) return { status: 400, data: { error: 'Choose a date and a time.' } };
    body.at = at(body.date, body.time, w.tz);
  }
  try {
    if (path === '/api/state' && method === 'GET') return st();
    if (path === '/api/settings' && method === 'POST') { await w.saveSettings(body); return st({ message: 'Saved.' }); }
    if (path === '/api/clients' && method === 'POST') { const c = await w.saveClient(null, body); return st({ client: c.id, message: 'Added.' }); }
    if ((m = path.match(/^\/api\/clients\/(cl_[a-z0-9]+)$/))) {
      if (method === 'GET') return ok({ file: await w.clientFile(m[1]) });
      if (method === 'POST') { await w.saveClient(m[1], body); return st({ file: await w.clientFile(m[1]), message: 'Saved.' }); }
    }
    if (path === '/api/times' && method === 'POST') return ok({ times: w.freeTimes(body.type, { except: body.except ?? null }).slice(0, 150).map((x) => ({ at: x, date: local(x, w.tz).date, label: w.when(x) })) });
    if (path === '/api/appointments' && method === 'POST') { const a = await w.book(body, { check: !body.force }); return st({ appointment: a.id, message: 'Booked. They\'ve been sent the time.' }); }
    if ((m = path.match(/^\/api\/appointments\/(ap_[a-z0-9]+)\/(paid|move|cancel|noshow|note)$/)) && method === 'POST') {
      if (m[2] === 'paid') { await w.paid(m[1], { method: body.method, amount: body.amount, send: body.send !== false }); return st({ message: body.send === false ? 'Marked as paid.' : 'Marked as paid. The receipt is on its way.' }); }
      if (m[2] === 'move') { await w.move(m[1], body); return st({ message: 'Moved. They\'ve been told.' }); }
      if (m[2] === 'cancel') { await w.cancel(m[1], { tell: body.tell !== false }); return st({ message: body.tell === false ? 'Cancelled.' : 'Cancelled. They\'ve been told.' }); }
      if (m[2] === 'noshow') { await w.cancel(m[1], { noshow: true }); return st({ message: 'Marked as not coming.' }); }
      await w.saveNote(m[1], body.note); return st({ message: 'Note saved.' });
    }
    if (path === '/api/tick' && method === 'POST') { const r = await w.tick(); return st({ message: `${r.reminders} reminders sent.` }); }
    return null;
  } catch (e) {
    if (e instanceof InputError) return { status: e.status ?? 400, data: { error: e.message } };
    throw e;
  }
}

return { cents, initials, STATUSES, Stillwater, dashboard };
})();
mods["sim"] = (function () {
// The demo: a made-up counselling practice with its clients, a few weeks of sessions, payments,
// receipts and notes. Used by the in-browser demo, the tests and the screenshots. Nothing is
// sent and nobody here is real.

const { at } = mods["when"];

const DEMO_NOW = Date.parse('2026-12-16T15:20:00Z'); // a Wednesday, 10:20 in New York
const T = (iso) => Date.parse(iso);
const NOTES = [
  'Went over the past week and what felt hardest. Agreed to try the evening wind-down plan and notice what gets in the way.',
  'Followed up on last time. The plan helped on two nights out of five. Looked at what was different on those nights.',
  'Shorter check-in today. Talked about the trip next month and how to keep the routine going while away.',
  'Reviewed goals from the first session. Two are going well; we\'ll put more time on the third next week.',
];

async function demoSetup(w, clock) {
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
function fakeStripe() {
  const sessions = [];
  return {
    sessions,
    async checkout(key, o) { const id = `cs_demo_${sessions.length + 1}`; sessions.push({ id, ...o }); return { id, url: `https://checkout.stripe.example/pay/${id}` }; },
  };
}

return { DEMO_NOW, demoSetup, fakeStripe };
})();
window.StillwaterEngine = mods;
})();
