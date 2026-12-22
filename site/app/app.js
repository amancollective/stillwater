/* Stillwater's dashboard: your week, sessions, clients and their files, payments, hours and
   settings. On GitHub Pages (or with #demo) it runs a demo: the same code, with a made-up
   counselling practice, kept in this tab. Nobody in it is real and nothing is sent. */
(function () {
  'use strict';
  var E = window.StillwaterEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('stillwater-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('stillwater-demo') === '1'; } catch (e) { return false; } })();
  var S = null, D = null, CLOCK = null;
  var ui = { busy: false, week: null, file: null, fileId: null, times: null, timesFor: null, hide: false };
  try { ui.hide = localStorage.getItem('stillwater-initials') === '1'; } catch (e) { /* private mode */ }
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v; else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(t) { var x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 6500); }
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function check(label, input) { return el('label', { class: 'check' }, [input, label]); }
  function ago(iso) { if (!iso) return 'never'; var s = Math.round((S.now - Date.parse(iso)) / 1000); if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; return Math.round(s / 86400) + ' d ago'; }
  function find(list, id) { return S[list].find(function (x) { return x.id === id; }); }
  function units(c) { return (c / 100).toFixed(c % 100 ? 2 : 0); }
  function clock12(hm) { var h = Number(hm.slice(0, 2)), m = hm.slice(3); return (h % 12 || 12) + ':' + m + (h < 12 ? ' AM' : ' PM'); }
  function addDays(d, n) { var t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  function monday(d) { var wd = new Date(d + 'T12:00:00Z').getUTCDay(); return addDays(d, wd === 0 ? -6 : 1 - wd); }
  function dayLabel(d) { var t = new Date(d + 'T12:00:00Z'); return (d === S.today ? 'Today, ' : '') + t.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }); }
  function who(name, initials) { return ui.hide ? initials : name; }
  function status(a) {
    if (a.status === 'booked' && a.at + a.minutes * 60e3 < S.now) return el('span', { class: 'st past', text: a.noteDone ? 'Done' : 'Note to write' });
    return el('span', { class: 'st ' + a.status, text: S.statuses[a.status] });
  }
  function paidBadge(a) { return a.paid ? el('span', { class: 'badge ok', text: 'Paid ' + a.paid.money }) : a.fee && ['booked', 'done'].indexOf(a.status) >= 0 ? el('span', { class: 'badge wait', text: 'Unpaid ' + a.feeMoney }) : null; }
  function copy(text) { navigator.clipboard.writeText(text).then(function () { toast('Copied.'); }, function () { toast('Your browser didn\'t allow copying. Select it instead.'); }); }

  async function call(method, path, body) {
    var r;
    if (DEMO) {
      r = await E.core.dashboard(D, method, path, body || {});
      if (!r) r = { status: 404, data: { error: 'Not found.' } };
      r = JSON.parse(JSON.stringify(r));
    } else {
      var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Stillwater': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
      var data = {};
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.status === 401) { showLogin(); throw new Error(data.error || 'Please sign in.'); }
      r = { status: res.status, data: data };
    }
    if (r.data.appointments && r.data.clients) S = r.data;
    if (r.data.file) { ui.file = r.data.file; ui.fileId = r.data.file.id; }
    if (r.status >= 400) throw new Error(r.data.error || 'Something went wrong. Try again.');
    return r.data;
  }
  async function act(method, path, body, done) {
    if (ui.busy) return null;
    ui.busy = true;
    try { var r = await call(method, path, body); var msg = typeof done === 'function' ? done(r) : done || r.message; if (msg) toast(msg); return r; } catch (e) { toast(e.message); return null; } finally { ui.busy = false; render(); }
  }
  async function demoSetup() {
    CLOCK = { t: E.sim.DEMO_NOW };
    D = await E.core.Stillwater.create({ store: new E.store.Store({ now: function () { return CLOCK.t; } }), now: function () { return CLOCK.t; }, secret: 'demo-secret', publicUrl: 'https://care.whitfield.example', payments: E.sim.fakeStripe(), demo: true });
    await E.sim.demoSetup(D, CLOCK);
    S = D.state();
  }

  function route() { var h = location.hash.replace(/^#\/?/, ''); var q = h.split('?'); return { parts: (q[0] || 'week').split('/'), query: new URLSearchParams(q[1] || '') }; }
  function render() {
    if (!S) return;
    $('shell').hidden = false;
    $('demo-bar').hidden = !DEMO;
    $('hide-names').checked = ui.hide;
    var r = route(), v = r.parts;
    var nav = { session: 'week', 'new-session': 'week', client: 'clients' }[v[0]] || v[0];
    document.querySelectorAll('[data-nav]').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-nav') === nav); });
    var main = $('main');
    var keep = document.activeElement && main.contains(document.activeElement) ? document.activeElement.id : null;
    main.textContent = '';
    var page;
    if (v[0] === 'session' && find('appointments', v[1])) page = sessionPage(find('appointments', v[1]));
    else if (v[0] === 'new-session') page = newSessionPage(r.query);
    else if (v[0] === 'clients') page = clientsPage();
    else if (v[0] === 'client' && find('clients', v[1])) page = clientPage(find('clients', v[1]));
    else if (v[0] === 'payments') page = paymentsPage();
    else if (v[0] === 'hours') page = hoursPage();
    else if (v[0] === 'messages') page = messagesPage();
    else if (v[0] === 'settings') page = settingsPage();
    else if (v[0] === 'logs') page = logsPage();
    else page = weekPage();
    main.appendChild(page);
    if (keep && $(keep)) $(keep).focus();
  }

  /* ------------------------------------------------------------ the week */
  function sessionRow(a, showDay) {
    return el('a', { class: 'sess ' + a.status, href: '#/session/' + a.id }, [
      el('span', { class: 't', text: (showDay ? dayLabel(a.date).replace('Today, ', '') + ', ' : '') + clock12(a.time) }),
      el('span', { class: 'who' }, [el('b', { text: who(a.name, a.initials) }), el('span', { class: 'meta', text: a.typeName + (a.online && !/video/i.test(a.typeName) ? ', by video' : '') + (a.number && a.status !== 'held' ? ' · session ' + a.number : '') })]),
      el('span', { class: 'tags' }, [status(a), paidBadge(a)]),
    ]);
  }
  function weekPage() {
    var start = ui.week || monday(S.today), end = addDays(start, 7);
    var inWeek = S.appointments.filter(function (a) { return a.date >= start && a.date < end && a.status !== 'expired'; });
    var notes = S.appointments.filter(function (a) { return ['booked', 'done'].indexOf(a.status) >= 0 && a.at < S.now && !a.noteDone; });
    var held = S.appointments.filter(function (a) { return a.status === 'held'; });
    var days = [];
    for (var i = 0; i < 7; i++) { var d = addDays(start, i); var list = inWeek.filter(function (a) { return a.date === d; }); if (list.length || S.settings.hours.days.indexOf((i + 1) % 7) >= 0) days.push({ date: d, list: list }); }
    return el('div', {}, [
      head(start === monday(S.today) ? 'This week' : 'Week of ' + new Date(start + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }), [
        el('button', { class: 'btn', type: 'button', text: 'Earlier', onclick: function () { ui.week = addDays(start, -7); render(); } }),
        start !== monday(S.today) ? el('button', { class: 'btn', type: 'button', text: 'This week', onclick: function () { ui.week = null; render(); } }) : null,
        el('button', { class: 'btn', type: 'button', text: 'Later', onclick: function () { ui.week = addDays(start, 7); render(); } }),
        el('a', { class: 'btn primary', href: '#/new-session', text: 'Book a session' })]),
      el('div', { class: 'stats' }, [
        el('div', { class: 'stat' }, [el('b', { text: String(S.todayCounts.sessions) }), el('span', { text: 'sessions today' })]),
        el('div', { class: 'stat' }, [el('b', { text: String(S.todayCounts.paid) + ' of ' + S.todayCounts.sessions }), el('span', { text: 'paid' })]),
        el('div', { class: 'stat' }, [el('b', { text: String(notes.length) }), el('span', { text: notes.length === 1 ? 'note to write' : 'notes to write' })]),
        el('div', { class: 'stat' }, [el('b', { text: S.month.received }), el('span', { text: 'received this month' })]),
      ]),
      notes.length ? el('div', { class: 'card attn' }, [el('h2', { text: 'Notes to write' }), el('div', {}, notes.map(function (a) { return sessionRow(a, true); }))]) : null,
      held.length ? el('p', { class: 'note', text: held.length + (held.length === 1 ? ' booking is' : ' bookings are') + ' waiting for payment. The time is held for 30 minutes, then let go if it isn\'t paid.' }) : null,
      el('div', { class: 'days' }, days.map(function (d) {
        return el('section', { class: 'day' + (d.date === S.today ? ' today' : '') }, [el('h2', { text: dayLabel(d.date) }), d.list.length ? el('div', {}, d.list.map(function (a) { return sessionRow(a); })) : el('p', { class: 'meta', text: 'No sessions.' })]);
      })),
    ]);
  }

  /* ------------------------------------------------------------ one session */
  function sessionPage(a) {
    var past = a.at < S.now, live = a.status === 'booked' || a.status === 'held';
    var note = el('textarea', { id: 'note', rows: 9, placeholder: 'Only you can read this. It\'s encrypted before it\'s saved.' });
    if (ui.fileId === a.client && ui.file) { var x = ui.file.appointments.find(function (y) { return y.id === a.id; }); if (x) note.value = x.note; } else loadFile(a.client);
    var payMethod = el('select', { id: 'pay-method' }, [['cash', 'Cash'], ['cheque', 'Cheque'], ['card', 'Card, taken another way'], ['other', 'Other']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
    var payAmt = el('input', { id: 'pay-amount', value: units(a.fee), class: 'w90' });
    var tell = el('input', { type: 'checkbox', id: 'cancel-tell', checked: true });
    return el('div', {}, [
      head(a.typeName + ', ' + a.whenLong, [el('a', { class: 'btn', href: '#/client/' + a.client, text: who(a.name, a.initials) + '\'s file' })]),
      el('div', { class: 'card' }, [el('div', { class: 'row' }, [el('div', {}, [el('b', { text: who(a.name, a.initials) }), ' ', el('span', { class: 'meta', text: a.minutes + ' minutes' + (a.online ? ', by video' : '') + (a.code ? ', code ' + a.code : '') + (a.source !== 'You' ? ', booked from your ' + a.source.toLowerCase() : '') })]), el('div', { class: 'tags' }, [status(a), paidBadge(a)])]),
        a.paid ? el('p', { class: 'meta' }, ['Paid ' + a.paid.money + ' by ' + a.paid.method + ' ' + ago(a.paid.at) + '. Receipt ' + a.paid.receipt + '. ', a.receiptUrl ? el('a', { href: a.receiptUrl, target: '_blank', rel: 'noopener', text: 'Open the receipt' }) : null, ' ', a.receiptUrl ? el('button', { class: 'btn small', type: 'button', text: 'Copy link', onclick: function () { copy(a.receiptUrl); } }) : null]) : null]),
      ['booked', 'done', 'noshow'].indexOf(a.status) >= 0 ? el('div', { class: 'card stack wide' }, [el('h2', { text: 'Your note' }), note, el('div', { class: 'row' }, [el('span', { class: 'meta', text: 'Saving a note after the session marks it done.' }), el('button', { class: 'btn primary', type: 'button', id: 'note-save', text: 'Save note', onclick: function () { act('POST', '/api/appointments/' + a.id + '/note', { note: note.value }).then(function () { loadFile(a.client, true); }); } })])]) : null,
      !a.paid && ['booked', 'done', 'noshow'].indexOf(a.status) >= 0 ? el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/appointments/' + a.id + '/paid', { method: payMethod.value, amount: payAmt.value }); } }, [el('h2', { text: 'Mark as paid' }), el('div', { class: 'inline' }, [field('How', payMethod), field('Amount (' + S.settings.currency + ')', payAmt)]), el('p', { class: 'meta', text: 'A receipt goes to them by email.' }), el('div', {}, [el('button', { class: 'btn', type: 'submit', text: 'Mark as paid' })])]) : null,
      a.status === 'booked' ? moveCard(a) : null,
      live ? el('div', { class: 'card stack' }, [el('h2', { text: past ? 'They didn\'t come?' : 'Cancel' }),
        past ? el('div', {}, [el('button', { class: 'btn', type: 'button', text: 'Mark as didn\'t come', onclick: function () { act('POST', '/api/appointments/' + a.id + '/noshow', {}); } })]) : el('div', { class: 'stack' }, [check('Email them that it\'s cancelled', tell), el('div', {}, [el('button', { class: 'btn danger', type: 'button', text: 'Cancel this session', onclick: function () { if (confirm('Cancel ' + a.typeName.toLowerCase() + ' with ' + who(a.name, a.initials) + ' on ' + a.whenLong + '?')) act('POST', '/api/appointments/' + a.id + '/cancel', { tell: tell.checked }); } })])]),
        a.paid ? el('p', { class: 'meta', text: 'If you refund it, do that in your Stripe dashboard (or by hand). Stillwater doesn\'t move money.' }) : null]) : null,
    ]);
  }
  function moveCard(a) {
    var date = el('input', { type: 'date', id: 'move-date', value: a.date }), time = el('input', { type: 'time', id: 'move-time', value: a.time, step: 900 });
    return el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/appointments/' + a.id + '/move', { date: date.value, time: time.value }); } }, [el('h2', { text: 'Move' }), el('div', { class: 'inline' }, [field('Date', date), field('Time', time)]), el('p', { class: 'meta', text: 'They get an email (and a text if they agreed) with the new time.' }), el('div', {}, [el('button', { class: 'btn', type: 'submit', text: 'Move' })])]);
  }
  function loadFile(id, force) {
    if (!force && ui.fileId === id && ui.file) return;
    ui.fileId = id; ui.file = null;
    call('GET', '/api/clients/' + id).then(function () { render(); }, function (e) { toast(e.message); });
  }
  function newSessionPage(q) {
    var clients = S.clients.filter(function (c) { return !c.archived; });
    var client = el('select', { id: 'ns-client' }, clients.map(function (c) { return el('option', { value: c.id, selected: q.get('client') === c.id, text: c.name }); }));
    var type = el('select', { id: 'ns-type', onchange: function () { ui.times = null; render(); } }, S.settings.types.map(function (t) { return el('option', { value: t.id, text: t.name + ', ' + t.minutes + ' min, ' + t.feeMoney }); }));
    if (ui.nsType) type.value = ui.nsType;
    type.addEventListener('change', function () { ui.nsType = type.value; });
    if (ui.timesFor !== type.value) { ui.timesFor = type.value; ui.times = null; call('POST', '/api/times', { type: type.value }).then(function (r) { ui.times = r.times; render(); }); }
    var when = el('select', { id: 'ns-when' }, (ui.times || []).map(function (t) { return el('option', { value: String(t.at), text: dayLabel(t.date).replace('Today, ', '') + ', ' + t.label.split(' ').slice(1).join(' ') }); }));
    var fee = el('input', { id: 'ns-fee', class: 'w90', placeholder: 'Usual fee' });
    return el('div', {}, [head('Book a session'),
      clients.length ? el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/appointments', { client: client.value, type: type.value, at: Number(when.value), fee: fee.value }).then(function (r) { if (r) location.hash = '#/session/' + r.appointment; }); } }, [
        field('Client', client), field('Kind of session', type), field('Time', when, ui.times ? ui.times.length + ' free times in your hours' : 'Finding free times…'), field('Fee (' + S.settings.currency + ')', fee, 'Leave empty for the usual fee, or write a sliding-scale fee'),
        el('p', { class: 'meta', text: 'They get a confirmation by email, and a reminder before the session.' }), el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Book' })])]) : el('p', { class: 'card', text: 'Add a client first.' })]);
  }

  /* ------------------------------------------------------------ clients */
  function clientsPage() {
    var f = { name: el('input', { id: 'cl-name' }), email: el('input', { id: 'cl-email', type: 'email' }), phone: el('input', { id: 'cl-phone', type: 'tel' }), texts: el('input', { type: 'checkbox', id: 'cl-texts' }) };
    var active = S.clients.filter(function (c) { return !c.archived; }), archived = S.clients.filter(function (c) { return c.archived; });
    var table = function (list) { return el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', { text: 'Client' }), el('th', { text: 'Sessions' }), el('th', { text: 'Next' }), el('th', { text: 'Unpaid' })])]), el('tbody', {}, list.map(function (c) { return el('tr', {}, [el('td', {}, [el('a', { href: '#/client/' + c.id, text: who(c.name, c.initials) })]), el('td', { text: String(c.sessions) }), el('td', { text: c.next || '' }), el('td', { text: c.unpaid ? String(c.unpaid) : '' })]); }))]); };
    return el('div', {}, [head('Clients'),
      el('div', { class: 'card table-wrap' }, [active.length ? table(active) : el('p', { class: 'meta', text: 'No clients yet. They\'re added when they book, or add them here.' })]),
      el('form', { class: 'card stack wide', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/clients', { name: f.name.value, email: f.email.value, phone: f.phone.value, texts: f.texts.checked }).then(function (r) { if (r) location.hash = '#/client/' + r.client; }); } }, [el('h2', { text: 'Add a client' }), field('Name', f.name), el('div', { class: 'two-col' }, [field('Email', f.email), field('Mobile', f.phone)]), check('They agreed to get text reminders', f.texts), el('div', {}, [el('button', { class: 'btn', type: 'submit', text: 'Add client' })])]),
      archived.length ? el('details', { class: 'card' }, [el('summary', { text: 'Archived (' + archived.length + ')' }), table(archived)]) : null,
    ]);
  }
  function clientPage(c) {
    if (ui.fileId !== c.id || !ui.file) { loadFile(c.id); return el('div', {}, [head(who(c.name, c.initials)), el('p', { class: 'meta', text: 'Opening the file…' })]); }
    var file = ui.file, p = file.private;
    var f = { name: el('input', { id: 'cf-name', value: file.name }), email: el('input', { id: 'cf-email', type: 'email', value: file.email }), phone: el('input', { id: 'cf-phone', type: 'tel', value: file.phone }), texts: el('input', { type: 'checkbox', id: 'cf-texts', checked: file.texts }), dob: el('input', { id: 'cf-dob', type: 'date', value: p.dob || '' }), address: el('input', { id: 'cf-address', value: p.address || '' }), dx: el('input', { id: 'cf-dx', value: p.dx || '', class: 'w120' }), about: el('textarea', { id: 'cf-about', rows: 4, value: p.about || '' }) };
    var save = function (e) { e.preventDefault(); act('POST', '/api/clients/' + c.id, { name: f.name.value, email: f.email.value, phone: f.phone.value, texts: f.texts.checked, dob: f.dob.value, address: f.address.value, dx: f.dx.value, about: f.about.value }); };
    return el('div', {}, [head(who(file.name, c.initials), [el('a', { class: 'btn primary', href: '#/new-session?client=' + c.id, text: 'Book a session' })]),
      el('form', { class: 'card stack wide', onsubmit: save }, [el('h2', { text: 'Details' }), field('Name', f.name), el('div', { class: 'two-col' }, [field('Email', f.email), field('Mobile', f.phone)]), check('They agreed to get text reminders', f.texts),
        el('h3', { text: 'Private, encrypted' }), el('div', { class: 'two-col' }, [field('Date of birth', f.dob, 'For insurance statements'), field('Diagnosis code', f.dx, 'ICD-10, for insurance statements')]), field('Address', f.address), field('About them', f.about, 'Referral, preferences, anything you want at hand. Only you see this.'),
        el('div', { class: 'row' }, [el('button', { class: 'btn', type: 'submit', text: 'Save' }), el('button', { class: 'btn small', type: 'button', text: file.archived ? 'Bring back' : 'Archive', onclick: function () { act('POST', '/api/clients/' + c.id, { archived: !file.archived }); } })])]),
      el('div', { class: 'card' }, [el('h2', { text: 'Sessions and notes' }), file.appointments.length ? el('div', { class: 'timeline' }, file.appointments.filter(function (a) { return a.status !== 'expired'; }).map(function (a) {
        return el('article', { class: 'entry' }, [el('div', { class: 'row' }, [el('a', { href: '#/session/' + a.id, text: a.whenLong.replace(/ at .*/, '') + ', ' + a.typeName.toLowerCase() }), el('span', { class: 'tags' }, [status(a), paidBadge(a)])]), a.note ? el('p', { class: 'note-text', text: a.note }) : null]);
      })) : el('p', { class: 'meta', text: 'No sessions yet.' })]),
      el('p', { class: 'meta', text: 'Messages: ' + (S.messages.filter(function (m) { return m.client === c.id; }).length) + ' sent. See Messages for the list.' }),
    ]);
  }

  /* ------------------------------------------------------------ payments */
  function paymentsPage() {
    var csv = function () {
      var rows = [['Receipt', 'Paid on', 'Client', 'Session', 'Service', 'Code', 'Amount', 'Method']].concat(S.payments.map(function (a) { return [a.paid.receipt, a.paid.at.slice(0, 10), a.name, a.date, a.typeName, a.code || '', units(a.paid.amount), a.paid.method]; }));
      var text = rows.map(function (r) { return r.map(function (x) { x = String(x); return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; }).join(','); }).join('\n');
      var a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: 'stillwater-payments.csv' }); document.body.appendChild(a); a.click(); a.remove();
    };
    var unpaid = S.appointments.filter(function (a) { return ['booked', 'done'].indexOf(a.status) >= 0 && !a.paid && a.fee && a.at < S.now; });
    return el('div', {}, [head('Payments', [el('button', { class: 'btn', type: 'button', text: 'Download CSV', onclick: csv })]),
      el('div', { class: 'stats' }, [el('div', { class: 'stat' }, [el('b', { text: S.month.received }), el('span', { text: 'received this month' })]), el('div', { class: 'stat' }, [el('b', { text: String(S.month.sessions) }), el('span', { text: 'payments this month' })]), el('div', { class: 'stat' }, [el('b', { text: String(unpaid.length) }), el('span', { text: 'past sessions unpaid' })])]),
      unpaid.length ? el('div', { class: 'card attn' }, [el('h2', { text: 'Not paid yet' }), el('div', {}, unpaid.map(function (a) { return sessionRow(a, true); }))]) : null,
      el('div', { class: 'card table-wrap' }, [S.payments.length ? el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', { text: 'Receipt' }), el('th', { text: 'Client' }), el('th', { text: 'Session' }), el('th', { text: 'How' }), el('th', { class: 'num', text: 'Amount' })])]), el('tbody', {}, S.payments.map(function (a) { return el('tr', {}, [el('td', { class: 'mono', text: String(a.paid.receipt) }), el('td', {}, [el('a', { href: '#/session/' + a.id, text: who(a.name, a.initials) })]), el('td', { text: a.date + ', ' + a.typeName.toLowerCase() }), el('td', { text: a.paid.method }), el('td', { class: 'num mono', text: a.paid.money })]); }))]) : el('p', { class: 'meta', text: 'No payments yet.' })]),
      el('p', { class: 'meta', text: S.takesCards ? 'Card payments from the booking page are taken by Stripe and paid out to your bank by Stripe. Refunds are made in your Stripe dashboard.' : 'Card payments on the booking page are off. Turn them on under Settings.' }),
    ]);
  }

  /* ------------------------------------------------------------ hours and sessions */
  function hoursPage() {
    var h = S.settings.hours;
    var inp = function (id, v, extra) { return el('input', Object.assign({ id: id, value: v == null ? '' : String(v) }, extra || {})); };
    var dayBoxes = DAYS.map(function (n, i) { return el('input', { type: 'checkbox', 'data-day': String(i), checked: h.days.indexOf(i) >= 0 }); });
    var f = { tz: inp('h-tz', h.tz), from: inp('h-from', h.from, { type: 'time' }), to: inp('h-to', h.to, { type: 'time' }), bFrom: inp('h-bfrom', (h.breaks || [])[0] ? h.breaks[0].from : '', { type: 'time' }), bTo: inp('h-bto', (h.breaks || [])[0] ? h.breaks[0].to : '', { type: 'time' }), step: inp('h-step', h.step, { type: 'number', class: 'w90' }), buffer: inp('h-buffer', h.buffer, { type: 'number', class: 'w90' }), notice: inp('h-notice', h.noticeHours, { type: 'number', class: 'w90' }), horizon: inp('h-horizon', h.horizonDays, { type: 'number', class: 'w90' }) };
    var types = S.settings.types.map(function (t) { return { id: t.id, name: el('input', { value: t.name, 'aria-label': 'Name' }), minutes: el('input', { type: 'number', value: String(t.minutes), class: 'w90', 'aria-label': 'Minutes' }), fee: el('input', { value: units(t.fee), class: 'w90', 'aria-label': 'Fee' }), code: el('input', { value: t.code || '', class: 'w90', 'aria-label': 'Code' }), online: el('input', { type: 'checkbox', checked: t.online, 'aria-label': 'Online' }), keep: el('input', { type: 'checkbox', checked: true, 'aria-label': 'Keep' }) }; });
    var add = { id: '', name: el('input', { id: 'ty-new-name', placeholder: 'e.g. Couples session' }), minutes: el('input', { type: 'number', value: '80', class: 'w90' }), fee: el('input', { class: 'w90' }), code: el('input', { class: 'w90' }), online: el('input', { type: 'checkbox' }), keep: { checked: true } };
    var save = function (e) {
      e.preventDefault();
      var list = types.concat(add.name.value.trim() ? [add] : []).filter(function (t) { return t.keep.checked; }).map(function (t) { return { id: t.id || undefined, name: t.name.value, minutes: t.minutes.value, fee: t.fee.value, code: t.code.value, online: t.online.checked }; });
      act('POST', '/api/settings', { hours: { tz: f.tz.value, days: dayBoxes.filter(function (b) { return b.checked; }).map(function (b) { return Number(b.getAttribute('data-day')); }), from: f.from.value, to: f.to.value, breaks: f.bFrom.value && f.bTo.value ? [{ from: f.bFrom.value, to: f.bTo.value }] : [], step: f.step.value, buffer: f.buffer.value, noticeHours: f.notice.value, horizonDays: f.horizon.value }, types: list });
    };
    return el('form', { onsubmit: save }, [head('Hours and sessions', [el('a', { class: 'btn', href: S.bookingUrl, target: '_blank', rel: 'noopener', text: 'Open your booking page' }), el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'When clients can book' }), field('Time zone', f.tz), el('div', {}, [el('b', { class: 'lbl', text: 'Days' }), el('div', { class: 'days-pick' }, DAYS.map(function (n, i) { return check(n, dayBoxes[i]); }))]), el('div', { class: 'inline' }, [field('From', f.from), field('Until', f.to), field('Break from', f.bFrom), field('Break until', f.bTo)]), el('div', { class: 'inline' }, [field('Start times every (min)', f.step), field('Gap between sessions (min)', f.buffer), field('Notice (hours)', f.notice), field('Book up to (days)', f.horizon)])]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Kinds of session' }), el('p', { class: 'meta', text: 'What clients can book, how long it lasts, the fee, and the procedure code that goes on insurance statements (90834 is a 45-minute session, 90837 a 60-minute one, 90791 a first assessment; check your own).' }),
        el('table', { class: 'types' }, [el('thead', {}, [el('tr', {}, ['Name', 'Minutes', 'Fee (' + S.settings.currency + ')', 'Code', 'Video', 'Keep'].map(function (x) { return el('th', { text: x }); }))]), el('tbody', {}, types.concat([add]).map(function (t) { return el('tr', {}, [el('td', {}, [t.name]), el('td', {}, [t.minutes]), el('td', {}, [t.fee]), el('td', {}, [t.code]), el('td', {}, [t.online]), el('td', {}, [t.keep.nodeType ? t.keep : el('span', { class: 'meta', text: 'New' })])]); }))])]),
    ]);
  }

  /* ------------------------------------------------------------ messages, settings, logs */
  var KINDS = { booked: 'Confirmation', moved: 'New time', canceled: 'Cancellation', reminder: 'Reminder', receipt: 'Receipt' };
  function messagesPage() {
    return el('div', {}, [head('Messages', [el('button', { class: 'btn', type: 'button', text: 'Send what\'s due now', onclick: function () { act('POST', '/api/tick', {}); } })]),
      el('p', { class: 'meta', text: 'Every email and text Stillwater sent, newest first. They say when and where the session is, and nothing about why.' }),
      el('div', { class: 'card table-wrap' }, [S.messages.length ? el('table', {}, [el('tbody', {}, S.messages.slice(0, 150).map(function (m) { var c = find('clients', m.client); return el('tr', {}, [el('td', { class: 'meta', text: ago(m.at) }), el('td', { text: c ? who(c.name, c.initials) : '' }), el('td', { text: KINDS[m.kind] || m.kind }), el('td', { text: m.channel }), el('td', { class: m.status === 'failed' ? 'bad-text' : '', text: m.status === 'failed' ? 'Failed: ' + m.error : 'Sent' })]); }))]) : el('p', { class: 'meta', text: 'Nothing sent yet.' })])]);
  }
  function settingsPage() {
    var s = S.settings, p = s.practitioner;
    var inp = function (id, v, extra) { return el('input', Object.assign({ id: id, value: v == null ? '' : String(v) }, extra || {})); };
    var f = { practice: inp('s-practice', s.practice), email: inp('s-email', s.email, { type: 'email' }), currency: inp('s-currency', s.currency, { class: 'w90' }), pName: inp('s-pname', p.name), pCred: inp('s-pcred', p.credentials), pLic: inp('s-plic', p.license), pNpi: inp('s-pnpi', p.npi), pTax: inp('s-ptax', p.taxId), pAddr: inp('s-paddr', p.address), pPhone: inp('s-pphone', p.phone),
      video: inp('s-video', s.video, { placeholder: 'https://' }), policy: el('textarea', { id: 's-policy', rows: 2, value: s.policy }),
      payStripe: el('input', { type: 'checkbox', id: 's-stripe', checked: s.payments.mode === 'stripe' }), sKey: el('input', { id: 's-skey', type: 'password', autocomplete: 'off', placeholder: s.payments.keySet ? 'Saved. Paste a new one to change it.' : 'sk_live_… or rk_live_…' }), sHook: el('input', { id: 's-shook', type: 'password', autocomplete: 'off', placeholder: s.payments.secretSet ? 'Saved. Paste a new one to change it.' : 'whsec_…' }),
      remHours: inp('s-rem-hours', s.reminders.hoursBefore, { type: 'number', min: 2, max: 72, class: 'w90' }), remEmail: el('input', { type: 'checkbox', id: 's-rem-email', checked: s.reminders.email }), remText: el('input', { type: 'checkbox', id: 's-rem-text', checked: s.reminders.text }), superbill: el('input', { type: 'checkbox', id: 's-superbill', checked: s.receipts.superbill }),
      mHost: inp('s-m-host', s.mail.host), mPort: inp('s-m-port', s.mail.port, { type: 'number', class: 'w90' }), mUser: inp('s-m-user', s.mail.user), mPass: el('input', { id: 's-m-pass', type: 'password', autocomplete: 'off', placeholder: s.mail.passSet ? 'Saved. Type a new one to change it.' : '' }), mFrom: inp('s-m-from', s.mail.from, { placeholder: 'Your Name <you@yourpractice.com>' }),
      tSid: inp('s-t-sid', s.twilio.sid), tToken: el('input', { id: 's-t-token', type: 'password', autocomplete: 'off', placeholder: s.twilio.tokenSet ? 'Saved. Paste a new one to change it.' : '' }), tFrom: inp('s-t-from', s.twilio.from) };
    var save = function (e) { e.preventDefault(); act('POST', '/api/settings', { practice: f.practice.value, email: f.email.value, currency: f.currency.value.toUpperCase(), practitioner: { name: f.pName.value, credentials: f.pCred.value, license: f.pLic.value, npi: f.pNpi.value, taxId: f.pTax.value, address: f.pAddr.value, phone: f.pPhone.value }, video: f.video.value, policy: f.policy.value, payments: { mode: f.payStripe.checked ? 'stripe' : 'none', stripeKey: DEMO ? undefined : f.sKey.value, webhookSecret: DEMO ? undefined : f.sHook.value }, reminders: { hoursBefore: f.remHours.value, email: f.remEmail.checked, text: f.remText.checked }, receipts: { superbill: f.superbill.checked }, mail: DEMO ? undefined : { host: f.mHost.value, port: f.mPort.value, user: f.mUser.value, pass: f.mPass.value, from: f.mFrom.value }, twilio: DEMO ? undefined : { sid: f.tSid.value, token: f.tToken.value, from: f.tFrom.value } }); };
    return el('form', { onsubmit: save }, [head('Settings', [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Your practice' }), el('div', { class: 'two-col' }, [field('Practice name', f.practice), field('Your email', f.email, 'Replies from clients come here')]), el('div', { class: 'two-col' }, [field('Your name', f.pName), field('Credentials', f.pCred, 'e.g. LCSW, LMFT, PhD')]), field('Address', f.pAddr, 'Where in-person sessions happen; on confirmations and receipts'), el('div', { class: 'two-col' }, [field('Phone', f.pPhone), field('Currency', f.currency)])]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Video sessions' }), field('Your video room link', f.video, 'Sent with video sessions. Stillwater doesn\'t host video: use the service you already trust for that.'), field('Cancellation policy', f.policy, 'On the booking page and in confirmations')]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Card payments (Stripe)' }), check('Clients pay by card when they book', f.payStripe), DEMO ? el('p', { class: 'note', text: 'In the demo, payments are pretend and nothing is charged.' }) : null, el('div', { class: 'two-col' }, [field('Secret key', f.sKey, 'A restricted key that can write Checkout Sessions is enough'), field('Webhook signing secret', f.sHook)]), el('p', { class: 'meta', text: 'In Stripe, add a webhook endpoint at ' + (S.publicUrl || 'your STILLWATER_PUBLIC_URL') + '/stripe/webhook for checkout.session.completed and checkout.session.expired. Stillwater never sees card numbers: clients pay on Stripe\'s own page.' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Reminders and receipts' }), el('div', { class: 'inline' }, [field('Hours before a session', f.remHours)]), check('Email reminders', f.remEmail), check('Text reminders, to clients who agreed', f.remText), check('Put insurance details on receipts (license, NPI, tax ID, codes, date of birth), so clients can claim out-of-network', f.superbill), el('div', { class: 'two-col' }, [field('License', f.pLic), field('NPI', f.pNpi)]), field('Tax ID', f.pTax)]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Email' }), DEMO ? el('p', { class: 'note', text: 'In the demo, nothing is sent.' }) : null, el('div', { class: 'two-col' }, [field('SMTP server', f.mHost), field('Port', f.mPort, '465 or 587')]), el('div', { class: 'two-col' }, [field('User name', f.mUser), field('Password', f.mPass)]), field('From', f.mFrom), el('p', { class: 'meta', text: 'Use a mail provider that will sign a business associate agreement with you if your work needs one.' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Texts (Twilio)' }), el('div', { class: 'two-col' }, [field('Account SID', f.tSid), field('Auth token', f.tToken)]), field('From number', f.tFrom, 'Or a messaging service SID'), el('p', { class: 'meta', text: 'Set your number\'s "A message comes in" webhook to ' + (S.publicUrl || 'your STILLWATER_PUBLIC_URL') + '/twilio/sms, so STOP replies are seen.' })]),
    ]);
  }
  function logsPage() {
    return el('div', {}, [head('Logs'), el('div', { class: 'card table-wrap' }, [S.logs.length ? el('table', {}, [el('tbody', {}, S.logs.map(function (l) { return el('tr', {}, [el('td', { class: 'meta', text: ago(l.at) }), el('td', { class: l.level === 'warn' ? 'bad-text' : '', text: l.text })]); }))]) : el('p', { class: 'meta', text: 'Nothing yet.' })])]);
  }

  function showLogin() { $('shell').hidden = true; $('login').hidden = false; $('login-password').focus(); }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Stillwater': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = data.error || 'That didn\'t work.'; return; }
    $('login').hidden = true;
    start();
  });
  $('hide-names').addEventListener('change', function () { ui.hide = $('hide-names').checked; try { localStorage.setItem('stillwater-initials', ui.hide ? '1' : '0'); } catch (e) { /* private mode */ } render(); });
  window.addEventListener('hashchange', function () { render(); $('main').focus(); });
  async function start() {
    try { if (DEMO) await demoSetup(); else await call('GET', '/api/state'); render(); } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();
