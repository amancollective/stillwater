# Contributing to Stillwater

Thanks for helping. Stillwater is for therapists working on their own. It holds their clients' details and their notes, and it messages clients in their name, so changes that keep it small, private and careful are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Stillwater uses only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # booking, payments, receipts, notes and the public pages
npm run build   # after changing src/, copy it into the demo
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the dashboard, the booking page, receipts, Stripe's webhook and Twilio's texts. |
| `src/core.js` | Hours, free times, sessions, payments, receipts, reminders, client files and the dashboard's routes. |
| `src/pages.js` | The booking page, the pages after paying, and receipts. Plain HTML that works without JavaScript. |
| `src/stripe.js` | Stripe Checkout payment pages, and checking Stripe's webhook signatures. |
| `src/crypto.js` | Encrypting notes, private details and keys (AES-256-GCM). |
| `src/send.js` | Sending email through your mail server and texts through Twilio. |
| `src/sim.js` | A made-up counselling practice, for the demo and the tests. |
| `site/app/` | The dashboard. Also the demo. |
| `test/` | Tests using Node's built-in test runner. |

## Guidelines

- **Messages say when and where, never why.** Nothing clinical goes in an email, a text or a payment description.
- **Notes and private details stay encrypted** in the data file. Don't add a feature that writes them anywhere else.
- **No card numbers.** Clients pay on Stripe's own page; Stillwater never sees a card.
- **Client pages work without JavaScript** and on a phone.
- **No dependencies.** Stillwater uses only Node.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
