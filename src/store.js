// Your practice, clients, appointments, payments and private notes, kept in one JSON file (or
// in memory, for the demo). Notes and client details you mark private are kept encrypted.

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const defaultSettings = () => ({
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

export class Store {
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
export async function fileStore(dir, opts = {}) {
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
