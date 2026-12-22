// Card payments with Stripe Checkout: a payment page hosted by Stripe for each booking, and
// checking that the events Stripe sends back really came from Stripe. Stillwater never sees
// card numbers.
import { request } from './http.js';

/** Starts a Stripe Checkout payment page. Returns { id, url }. */
export async function checkout(secretKey, { amount, currency, name, email, successUrl, cancelUrl, expiresAt, reference }, f = globalThis.fetch) {
  const form = new URLSearchParams({
    mode: 'payment', success_url: successUrl, cancel_url: cancelUrl, client_reference_id: reference,
    'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': currency.toLowerCase(), 'line_items[0][price_data][unit_amount]': String(amount), 'line_items[0][price_data][product_data][name]': name,
    'metadata[appointment]': reference, expires_at: String(Math.floor(expiresAt / 1000)),
  });
  if (email) form.set('customer_email', email);
  const r = await request(f, 'https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST', headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString(), label: 'Stripe', tries: 2,
    explain: (status, data) => (status === 401 ? 'Stripe didn\'t accept your secret key. Check it under Settings.' : data?.error?.message ? `Stripe said: ${data.error.message}` : ''),
  });
  return { id: r.id, url: r.url };
}

/**
 * Stripe signs each webhook: the Stripe-Signature header holds a time (t=) and an HMAC-SHA256
 * (v1=) of "time.body" with your endpoint's signing secret. Events older than 5 minutes are
 * turned away. See Stripe's "Verify webhook signatures".
 */
export async function verifyEvent(secret, header, body, now = Date.now()) {
  const crypto = await import('node:crypto');
  const parts = Object.fromEntries(String(header ?? '').split(',').map((p) => p.split('=')).filter((p) => p.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
  const sigs = String(header ?? '').split(',').filter((p) => p.trim().startsWith('v1=')).map((p) => p.trim().slice(3));
  const t = Number(parts.t);
  if (!secret || !t || !sigs.length || Math.abs(now / 1000 - t) > 300) return null;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  const ok = sigs.some((s) => s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)));
  if (!ok) return null;
  try { return JSON.parse(body); } catch { return null; }
}
