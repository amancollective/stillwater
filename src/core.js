// Stillwater: your hours and session types, the booking page, card payments through Stripe,
// receipts (with the details insurers ask for, if you want them), reminders, and each client's
// private file with their sessions and your notes. Notes and private details are encrypted
// before they're saved. Also the dashboard's routes, shared by the server and the demo.
import { newId, newSecret, sealer } from './crypto.js';
import { InputError } from './store.js';
import { local, at, label, validZone, addDays } from './when.js';
import { cleanEmail, cleanPhone, firstName } from './contacts.js';

const clean = (s, max = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanBlock = (s, max = 20000) => String(s ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const HOUR = 3600e3, DAY = 864e5;
const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const hm = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const cents = (v) => { const n = Math.round(Number(String(v ?? '').replace(/[^\d.-]/g, '')) * 100); return Number.isFinite(n) ? n : NaN; };
export const initials = (name) => String(name ?? '').trim().split(/\s+/).map((w) => w[0]?.toUpperCase() ?? '').slice(0, 2).join('');
export const STATUSES = { held: 'Waiting for payment', booked: 'Booked', done: 'Done', canceled: 'Cancelled', noshow: 'Didn\'t come', expired: 'Not paid in time' };
const ACTIVE = ['held', 'booked'];

export class Stillwater {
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
export async function dashboard(w, method, path, body = {}) {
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
