# Urri Travels CRM

One app for a travel business: leads, itineraries, quotations, bookings, suppliers, finance, WhatsApp, email, SMS and calls, staff, reports, a public booking website, and separate portals for customers, agents and suppliers. Set up for Bangladesh and Nepal: taka, Nepali rupees and dollars first, 27 currencies in all.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer. Nothing else: the database is built in.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:4000. The first start builds the app and fills it with demo data.

| Address | For |
|---|---|
| `/` | Staff |
| `/site` | Public website and online booking |
| `/portal` | Customers |
| `/agent` | B2B agents |
| `/supplier` | Suppliers |
| `/site/visa`, `/site/services` | Visa pages and requests for a single service |

[Who uses it, and what they can do](docs/USER-STORIES.md)

### Demo logins

The password for every demo account is `Travel2026demo`.

| Staff login | Role |
|---|---|
| `admin@urritravels.example` | Super Admin |
| `manager@urritravels.example` | Branch Manager |
| `sales@urritravels.example` | Sales Manager |
| `consultant@urritravels.example` | Travel Consultant |
| `nepal@urritravels.example` | Travel Consultant, Kathmandu branch |
| `operations@urritravels.example` | Operations |
| `reservations@urritravels.example` | Reservations |
| `finance@urritravels.example` | Finance |
| `marketing@urritravels.example` | Marketing |
| `support@urritravels.example` | Support |

- Agent portal: `agent@partner.example`
- Supplier portal: `shagor@supplier.example`
- Customer portal: `ayesha.siddiqua@customer.example`. Customers sign in with a one-time code. On a local install with no email or SMS connected, the code is shown on the screen.

### Start with your own data

This deletes the demo data and creates one administrator. The supplier directory, destinations, currencies and visa checklists stay. The login is printed at the end; to choose it, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` first.

```bash
npm run reset -- --empty
```

### Get a newer version

```bash
git pull
```

```bash
npm install
```

```bash
npm start
```

Your data stays. To load the newest demo data instead, run `npm run reset` before `npm start`. It deletes everything in the CRM first.

## How the daily work goes

- **New sale** (top of every staff screen): pick a customer or agent, add services one by one or as a package, choose the vendor for each, and book. Drafts are kept.
- **Vendor prices** (Suppliers): what each vendor charges. Type them, import an Excel list, or let vendors send their own in the portal and approve them.
- **Price rules** (Settings): what you add on top, by service, buyer and season.
- **Cash and bank** (Finance): every receipt and payment lands on an account. Count the cash at the end of the day.
- **Passports we hold** (Visa and insurance): where each passport is, with receipts.
- **Drivers and guides** (Transport): **Job page** gives each one a private link. **Send job** on a booking sends it by WhatsApp.
- **Company customers** (the customer page): set the credit limit and days to pay, use **Bill to a company** on a booking, and take one payment for many.
- **Vendor accounts** (Finance): what you owe by currency, many bills in one payment run, credits due back, and statement checks. **Ask vendors** gets prices from several vendors at once.
- **Before the trip** (each booking): split the payment, use a payment plan, check slips, see what is missing before travel, and answer change requests. **Finance > Payment slips** and **Operations > Ready to travel** show all of them.
- **Trip types**: groups with Umrah and Hajj tools, treks with heights, health forms, crew and gear hire, company travel with approvals and spending, and events with sign-up and door check-in. Each can be switched off.
- **After the trip**: **Finance > Trip accounts** compares planned and real profit, lists what is still open and locks the money once a trip is closed. **Claims** follows insurance, airline, baggage and visa claims from papers to payout. **Feedback > Offers to guests** answers a poor rating with travel credit or money back. Each trip can have a photo album that travellers add to. After about a year the owner gets a reminder with ideas for the next trip.
- **Winning customers**: **Online sales** lists unfinished website bookings, group sign-up pages and price alerts. **Finance > Vouchers and credit** holds gift vouchers and travel credit. **Feedback > Website reviews** decides what the website shows. Agents find their own page under **My brand**. Reminder times and gift limits are in **Settings > Prices, payments and tax**. Rules for gift vouchers differ by country, so ask your accountant first.
- **During the trip**: the travel kit link shows today and tomorrow, the driver, vouchers, chat, a packing list, shared costs and an SOS button, and opens without internet once it was seen. **Operations > Live trips** shows each trip in red, amber or green and SOS alerts on top. Change a flight from **Flights > Tickets** or the booking: the app finds every trip on it, moves the pickups and writes the messages. Vendors are asked shortly before arrival if everything is ready, and **Another vendor** replaces one in one step. Each group departure has a private leader page for roll call, rooms, notices, expenses and incidents. Duty phones for SOS are in **Settings > Prices, payments and tax > During the trip**. The emergency numbers on the page are general public numbers; check them for the places you sell.
- **Support desk** (Inbox): see who is writing (customer, company, vendor, agent, driver or guide) and every message and call with that person in one story. Queues, reply deadlines, private notes, cases and a rating when a case is finished. Travellers on a trip come first. Set queues, opening hours and reply times in **Settings > Support desk**.
- **Email desk**: several mailboxes (bookings, accounts, support) with their own name, signature and queue, added under **Settings > Support desk > Mailboxes**. A mailbox can be for named people only. Replies go from the right address and stay in the same thread, with CC and attachments. The original layout opens in a locked view that loads nothing from outside. Bounces mark the message as failed; automatic replies and mailing lists are kept without opening an enquiry. Uses ordinary web hosting mail (IMAP and SMTP with a password); only mail arriving after you connect is brought in.
- **Website chat and social messages**: visitors chat from your website without an account and see only their own chat; if they leave, the answer goes to their email. Messenger, Instagram and Viber arrive in the same inbox once connected under **Settings > Integrations**; until then they can be tried in the sandbox. Meta needs to approve your app, and Viber charges for bot accounts.
- **Chat**: talk inside the product, with no outside account. Staff open a chat with one person, a chat for one trip (traveller, vendor, driver, guide, group leader) or a team chat, from **Chat** or from a booking. Customers, agents and vendors write from their portal; travellers, drivers, guides and group leaders from their private page. Outside people see names and roles only, and reach each other only in a trip chat that staff opened. Text, photos, files and voice notes. Someone who is away gets an email or WhatsApp with a link, never the message itself. It is part of the support desk.
- **Features** (Settings): switch off what you do not use.
- **Website visa pages**: switch on **Show on the website** for each visa rule you have checked.

## Selling it to other agencies

One installation can serve many agencies, each with its own database, files, staff and website.

```bash
npm run saas
```

- The first start prints the owner's email and password. Set `OWNER_EMAIL` and `OWNER_PASSWORD` in `.env` to choose them.
- The product page and sign-up are at http://localhost:4000, and the owner's console is at http://localhost:4000/console.
- Each agency gets its own address, such as http://himalaya.localhost:4000. Chrome, Edge and Firefox open these on your computer without any setup.
- A CRM already in `data` becomes the first agency, at the address set by `HOME_SLUG` (`urri` if not set).
- Plan names and prices are samples. Change them in the console before you sell.

To put it on the internet you need a server, a domain, a DNS record for `*.your-domain` as well as `your-domain`, and a certificate that covers both (usually at a reverse proxy such as Caddy or nginx). Set `BASE_URL` to the main address and `TRUST_PROXY=1`. Back up the whole `data` folder, which holds every agency and the keys.

## Supplier directory

Every install starts with 577 real hotels, tour operators and airlines in 22 countries that Bangladeshi and Nepali travellers visit often, with phone, website, address and map position where the source has them. They are marked **Directory listing**.

- They come from [Overture Maps](https://overturemaps.org) (release 2026-12-16, [CDLA-Permissive-2.0](https://cdla.dev/permissive-2-0/), part Apache-2.0). Nobody has checked them by phone, so confirm the details before you book.
- They have **no rates, star ratings or contracts**, and listing a company does not mean it works with Urri Travels. Ask for rates, add them on the hotel or supplier page, then change its status.
- The demo's packages, prices, bookings, people and `.example` companies are made up. Real companies are never used in them.

## Sandbox and live services

Until you add your own accounts, messages, calls, payments, flight search and the hotel bed bank run in a **sandbox**: every screen and flow works, but nothing leaves your computer and no money moves. A yellow bar in the app says so.

Add your keys under **Settings > Integrations**. Each service switches to live on its own.

| Service | Works with |
|---|---|
| WhatsApp messages and calls | Meta WhatsApp Cloud API |
| Email, both ways | Any SMTP and IMAP mailbox |
| SMS | Twilio, or any HTTP gateway |
| Office phone line with a phone in the browser | Your own Asterisk server and a local SIP line (see below) |
| Phone calls, menu and recording | Twilio Voice |
| Online payments | SSLCommerz (bKash, Nagad, Rocket, cards), Khalti or Stripe |
| Leads | Facebook and Instagram Lead Ads, Google Ads forms, or your own site through the API key |
| Flights | Duffel |
| Hotel bed bank (search only) | Hotelbeds |

### Moving from another system

Settings > Import and export reads Excel or CSV. "Open bookings" brings trips that have not ended, with the amount already paid. Nothing is sent to the customer and no money is added to cash or bank accounts, so set opening balances there. Uploading the same file again adds nothing.

### Passport reader

Customer > Travellers > Read passport takes the two code lines at the foot of the photo page (typed, or from a passport scanner that types them), checks the digits and fills the form. It does not read pictures, and nothing is sent outside.

### Off-site backup and alerts

Settings > Integrations > Off-site backup takes any S3-compatible storage and a passphrase. After the nightly backup an encrypted copy is sent there. To restore, download the `.enc` file and run `BACKUP_PASSPHRASE=… node scripts/open-backup.mjs <file.enc> urri.db`. Keep the passphrase and the server's `DATA_KEY` somewhere else: both are needed for a full restore. Administrators are told once a day, in the app and by email, when a backup, a send or the money check fails.

### Partner API

Settings > Integrations > Partner API keys. A key may read bookings, read packages and departures, or send enquiries; it never returns costs, contact details or passports. Send it as `Authorization: Bearer …`. The description is at `/api/v1/openapi.json`. With an events address, new enquiries, bookings and payments are posted there, signed with HMAC-SHA256 in `X-Signature` and retried up to five times. Limit: 120 calls a minute per key.

### Service desk

Managers (anyone who may export reports) see who is waiting, live calls and who is free; a report of answer and solve times, calls, cases, ratings and AI use for any days; and score calls and chats on a five-line sheet. Each person sees only their own scores.

### AI assistant

Add your own Claude API key under **Settings > Integrations > AI assistant** and write **help articles** under Settings > Support desk. Staff get a draft, a summary, a translation and a topic for any chat; nothing is sent until a person sends it. Automatic answers are off until you turn them on: the assistant says it is AI, answers only from your articles, never states a price or promise that is not in them, and passes everything else to a person. Card, passport and ID numbers and email addresses are removed before text is sent. A monthly limit in US dollars stops all use. Tested against a stand-in for the service, not with a real key; try your own questions in **Try a question** before turning it on.

#### AI on the phone

The CRM decides what the AI says; a **speech service** of your choice turns voice into text and back. Put its SIP address in **Settings > Integrations > Office phone line**, choose when it answers under Settings > Support desk, and download the server files again. The service then:

- receives the call with the header `X-Call-Id`,
- posts `{"uid": "<that id>", "text": "<what the caller said>"}` to `/webhooks/voice` with the header `X-Phone-Key` (the phone line's shared key); an empty text returns the greeting,
- speaks the `say` it gets back, and acts on `action`: `listen`, `transfer` (SIP transfer to `people` on your phone server) or `end`,
- posts `{"uid": "<id>", "done": true}` when the caller is finished.

If it cannot be reached, the call rings your team as usual. **Reminder calls** (a button on the customer page) go only to customers who ticked automated calls, during opening hours; add the line in `reminders.sh` to the phone server's timer (cron). Tested with a second Asterisk standing in for the speech service; no real service is connected yet.

### Office phone line

For a local line without Twilio. You need a small server with a fixed address, a SIP line from a licensed phone company and a certificate for the phone server.

1. **Settings > Integrations > Office phone line**: enter the server address (`wss://…:8089/ws`), a long shared key and the line details.
2. **Settings > Support desk > Phone line**: download the server files and follow the `README.txt` inside. Download again after adding or removing staff.

Staff then ring out and answer in the browser, with hold, mute and passing a call to a colleague. Waiting callers can press 1 to be called back; unanswered and after-hours calls go to voice mail. Recordings and call-back tasks appear in the CRM. This has been tested with a real Asterisk 20 server and a stand-in for the phone company, not with a real line.

**The live connections have not been tested against real accounts.** They are written to each provider's documentation and the incoming events are checked for signatures, but try each one with test keys before you rely on it.

Webhooks, lead ads and customer links need a public `https://` address. Set `BASE_URL` in `.env` to it.

## Good to know

- **Check the numbers.** Tax rules, exchange rates and visa checklists in the demo are examples, not advice. Set your own under Settings before you invoice anyone.
- **Exchange rates** are market rates from 22 December 2026. Update them under Settings before you quote.
- **Photos.** The sample photos show the real places. They come from Wikimedia Commons and Flickr under open licences, so keep the credits: the website and PDFs show them by themselves, and the full list is at `/photo-credits`.
- **Phone app.** The CRM installs from the browser menu ("Add to Home Screen"). There is no App Store or Play Store app. Phones need an `https://` address to install it and get notifications.
- **Calendar.** Each person gets a private calendar link for Google, Outlook or Apple Calendar, plus "Add to calendar" buttons. It is one way: changes in the calendar do not come back.
- **Microsoft 365 mail** often blocks password sign-in for SMTP and IMAP. Use a mailbox that allows it.
- **Maps** load from OpenStreetMap and need an internet connection.

## Your data

Everything is in the `data` folder: the database, uploaded files, the encryption key and daily backups. Copy the whole folder to move or back up the CRM. The daily backups hold the database, not the uploaded files. A backup is of no use without `data/secret.key`, so keep a copy of that file somewhere safe.

To restore a backup, stop the app, rename the file from `data/backups` to `data/urri.db`, delete `urri.db-wal` and `urri.db-shm` if they exist, and start again.

## Backups and health

A copy of the database is made every night, with the uploaded files, in `data/backups`. To put one back, stop the CRM and run:

```bash
node scripts/restore.js data/backups/urri-2027-01-31.db
```

The data from before the restore is kept aside. Encrypted fields and files open only with the same `data/secret.key` (or `ENCRYPTION_KEY`), so keep a copy of it somewhere else.

**Settings > System health** shows the last background run and backup, free disk space, messages that did not go out (with **Try again**) and a nightly check that bookings, payments and accounts agree.

## Settings

Copy `.env.example` to `.env` to change the port, public address, data folder or HTTPS certificate.

## Security

Read [docs/SECURITY.md](docs/SECURITY.md) before the CRM goes on the internet.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Build if needed, then run |
| `npm run dev` | Run with live reload while editing the code |
| `npm test` | Run the automated tests on a temporary database |
| `npm run reset` | Delete all data and load the demo again |

GitHub builds the app and runs the tests on every push, on Node 22.13 and 24 (`.github/workflows/test.yml`).

## Code

- `server/`: Express API, SQLite database (`schema.js`), automation, PDFs, reports and integrations
- `client/`: React app for staff and the three portals
- `shared/`: pricing, constants and translations used by both
- `tests/`: end-to-end tests that start the real server
