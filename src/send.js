// Sending messages: email through your own mail server (SMTP), and texts through Twilio.
import { sendMail } from './smtp.js';
import crypto from 'node:crypto';
import { request } from './http.js';

const enc = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const wrap = (s) => b64(s).replace(/.{76}/g, '$&\r\n');

export function compose({ from, to, replyTo, subject, text, id, unsubscribe, date = new Date() }) {
  return [
    `From: ${from}`, `To: ${to}`, replyTo ? `Reply-To: ${replyTo}` : null, `Subject: ${enc(subject)}`, `Date: ${date.toUTCString()}`,
    `Message-ID: <${id}@stillwater.localhost>`, 'MIME-Version: 1.0',
    unsubscribe ? `List-Unsubscribe: <${unsubscribe}>` : null, unsubscribe ? 'List-Unsubscribe-Post: List-Unsubscribe=One-Click' : null,
    'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap(text), '',
  ].filter((l) => l !== null).join('\r\n');
}

export async function email(server, msg) {
  const addr = (s) => (/<([^>]+)>/.exec(s)?.[1] ?? s).trim();
  return sendMail(server, { from: addr(msg.from), recipients: [addr(msg.to)], raw: compose(msg) });
}

/** Sends a text with Twilio. to and from are phone numbers like +14165550100. */
export async function text({ sid, token, from }, { to, body }, f = globalThis.fetch) {
  const form = new URLSearchParams({ To: to, Body: body });
  if (/^MG/.test(from)) form.set('MessagingServiceSid', from); else form.set('From', from);
  return request(f, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST', headers: { Authorization: `Basic ${btoa(`${sid}:${token}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString(), label: 'Twilio', tries: 2,
    explain: (status, data) => (data?.code === 21610 ? 'This person has replied STOP to your number, so Twilio won\'t send them texts.' : data?.code === 21211 ? 'Twilio says that phone number isn\'t valid.' : data?.message ? `Twilio said: ${data.message}` : ''),
  });
}

/**
 * Twilio signs each webhook: HMAC-SHA1 with your auth token, over the full URL and then each
 * form field's name and value, sorted by name. See Twilio's "Webhooks security".
 */
export function validTwilio(token, url, params, signature) {
  if (!token || !signature) return false;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const want = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
  const a = Buffer.from(want), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
