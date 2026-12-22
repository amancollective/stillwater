<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/stillwater-logo-on-dark.svg">
    <img src="assets/brand/stillwater-logo.svg" alt="Stillwater" width="260">
  </picture>
</p>

<p align="center"><b>Booking, payments and notes for therapists in solo practice.</b><br>Stillwater puts the admin of a practice in one private place: a booking page that takes payment with Stripe, reminders that say when and where but never why, receipts with the details insurers ask for, and each client's file with your notes, encrypted. You host it.</p>

<p align="center">
  <a href="https://amancollective.github.io/stillwater/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#card-payments">Card payments</a> ·
  <a href="#privacy-and-what-it-isnt">Privacy</a>
</p>

![Stillwater's week for a made-up counselling practice. Today has four sessions, three of them paid, two notes are waiting to be written, and $2,580 was received this month. Alex Morgan's 9 AM session is paid with its note still to write, and later today Riley Torres's 2 PM session is unpaid.](docs/example.png)

## What it does

Most solo practices run on a calendar link, a payment app, a folder of notes and a spreadsheet of receipts. Stillwater does those jobs in one place:

1. **A booking page.** Clients choose a kind of session (a first session, a session, a video session) and a free time, worked out from your days, hours, break, the gap you want between sessions, how much notice you need and the sessions you already have. They give their name and email, and a mobile only if they want text reminders. It asks nothing about why they're coming.
2. **Card payments with Stripe.** With payments on, the client pays on Stripe's own page and the time is held for 30 minutes while they do. Once Stripe says it's paid, the session is booked and the confirmation and receipt go out. If they don't finish, the time is let go and nothing is charged. You can also book sessions yourself and mark them paid by cash, cheque or anything else, at whatever fee you choose (a sliding-scale fee, say).
3. **Reminders that say when, not why.** A confirmation, and a reminder a day before (or when you choose), by email and, for clients who agreed, by text. Video sessions include your video room link. Messages carry the time and the place, and nothing clinical.
4. **Receipts for insurance.** Each payment gets a numbered receipt at a private link the client can print or save as a PDF. Turn on the insurance details and it becomes a statement for out-of-network claims (sometimes called a superbill), with your credentials, license, NPI and tax ID, the client's date of birth, the procedure code for the kind of session and the diagnosis code from their file.
5. **Your week and your notes.** The week shows each session with whether it's paid and whether its note is written. Each session has a note, and each client a file with their details and every session's note, newest first. A switch shows **initials only**, for when your screen is shared.
6. **Payments.** What came in this month, what's unpaid, and every payment with a CSV to download for your accountant.

**Tested how.** Free times (days, hours, breaks, notice and gaps), holding a time while someone pays, Stripe's payment page and webhook (signatures, old or forged events, duplicate events, a client who pays twice), payments by cash, receipts with and without the insurance details, encryption of notes and private details in the data file, what reminders say, moving and cancelling, STOP, sign-in, and the booking and receipt pages are tested in [test/](test/), with Stripe, email and texts captured instead of sent. **It hasn't been run against a real Stripe account, mail server or Twilio account yet.** Use Stripe's test mode and book yourself first, and please [open an issue](https://github.com/amancollective/stillwater/issues) with what you find.

[Try the demo](https://amancollective.github.io/stillwater/app/). It runs the real code in your browser, with a made-up practice and made-up clients. Write today's note for Alex, mark Riley's session paid, or open a client's file. Nothing is sent and nothing is charged.

## Install it

You need [Node.js](https://nodejs.org) 22 or newer. Stillwater has no other dependencies.

**To try it on your own computer:**

```bash
git clone https://github.com/amancollective/stillwater.git
cd stillwater
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the dashboard only answers on that computer.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `STILLWATER_PUBLIC_URL` to the address Render gives you (or your own domain). Your data is kept on a disk, which needs one of Render's paid plans. Sign in with the `STILLWATER_PASSWORD` that Render made for you, under **Environment**, and keep a copy of `STILLWATER_SECRET` somewhere safe: without it your notes can't be read.

**With Docker:**

```bash
docker build -t stillwater .
docker run -d -p 8080:8080 -v stillwater-data:/data \
  -e STILLWATER_PASSWORD='choose-a-long-password' \
  -e STILLWATER_SECRET='a-long-random-value-you-keep-safe' \
  -e STILLWATER_PUBLIC_URL='https://book.yourpractice.com' \
  stillwater
```

Put it on `https` behind your usual proxy (set `STILLWATER_TRUST_PROXY=1` if the proxy is on another machine). Your booking page and receipt links need to be reachable from the internet; the dashboard is behind your password.

## Card payments

1. In your [Stripe dashboard](https://dashboard.stripe.com), make a restricted key that can write **Checkout Sessions** (or use your secret key).
2. Add a webhook endpoint at `https://<your Stillwater>/stripe/webhook` for the events `checkout.session.completed` and `checkout.session.expired`, and copy its signing secret.
3. Under **Settings**, paste both and tick **Clients pay by card when they book**.

Stillwater never sees card numbers. It checks Stripe's signature on every webhook and turns away events older than five minutes. Refunds are made in your Stripe dashboard: Stillwater doesn't move money. If a client somehow pays twice for one booking, it says so in **Logs** so you can refund one. Stripe's fees are Stripe's; see their pricing. Try it all in Stripe's test mode first.

## Email and texts

**Email** goes through your own mail server or provider. Under **Settings**, enter the SMTP server, port, user name, password and from address. For Gmail and Google Workspace, use an app password.

**Texts** go through your own [Twilio](https://www.twilio.com) number. Enter your account SID, auth token and number under **Settings**, and set the number's **A message comes in** webhook to `https://<your Stillwater>/twilio/sms`, so Stillwater sees STOP replies. Only clients who ticked the box on the booking page, or whom you marked as agreeing, are texted. In the US and Canada, register your number for business texting first, or carriers may block your texts.

## Privacy, and what it isn't

- **What's encrypted.** Your notes, each client's date of birth, address, diagnosis code and "about" notes, and your Stripe, mail and Twilio keys are encrypted (AES-256-GCM) before they're written to `stillwater.json`. Names, emails, phone numbers, session times and payments aren't, so Stillwater can send reminders and show your week.
- **Where the key lives.** Encryption only protects a copied data folder if the key isn't in it. Set `STILLWATER_SECRET` in your server's environment. If you don't, Stillwater makes one and keeps it in the data folder, which is convenient but means anyone with the folder can read the notes. **Lose the secret and your notes can't be read**, so keep a copy somewhere safe, and back up the data folder.
- **What messages say.** Confirmations, reminders and receipts say when and where a session is, and who with. Nothing clinical goes into an email, a text or a Stripe payment description.
- **What it isn't.** Stillwater hasn't been audited, and running it doesn't make you HIPAA compliant (or compliant with GDPR, PHIPA or anything else) by itself. That depends on where you host it, your mail and text providers (ask them for a business associate agreement if your work needs one), your backups and how you work. It isn't a full electronic health record: there's no intake forms, treatment plans, claims submission or client portal. It doesn't host video; use the video service you already trust and paste its room link.

## Settings

| Setting | What it does |
| --- | --- |
| `STILLWATER_PASSWORD` | Your dashboard password. Needed on any server. Without it, the dashboard only answers on the computer Stillwater runs on. |
| `STILLWATER_SECRET` | Encrypts your notes, private details and keys, and signs sign-ins. Set a long random value and keep a copy: without it your notes can't be read. |
| `STILLWATER_PUBLIC_URL` | The `https` address of Stillwater. Needed for receipt links, Stripe and Twilio. |
| `STILLWATER_DATA_DIR` | Where everything is kept. Default `./data`. |
| `STILLWATER_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

Your practice, hours, kinds of session and fees, reminders, receipts, Stripe, email and Twilio are set in the dashboard. Stillwater checks every minute for reminders that are due and for held times that weren't paid.

## Making changes

```bash
npm test        # booking, payments, receipts, notes and the public pages
npm run build   # copy src/ into the demo after you change it
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Stillwater is made by **Aman Dudeja**. If you'd like it set up for your practice, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Stillwater is released under the [GNU Affero General Public Licence, version 3](LICENSE). If you offer a changed version to others as a service, you must share your changes under the same licence.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's practice, clients, codes and notes are made up. Stripe and Twilio are trademarks of their owners; Stillwater isn't made by either or connected with them. The Stillwater name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
