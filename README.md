# Urri Travels CRM

One app for a travel business: leads, itineraries, quotations, bookings, suppliers, finance, WhatsApp, email, SMS and calls, staff, reports, a public booking website, and separate portals for customers, agents and suppliers.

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

### Demo logins

The password for every demo account is `Travel2026demo`.

| Staff login | Role |
|---|---|
| `admin@urritravels.example` | Super Admin |
| `manager@urritravels.example` | Branch Manager |
| `sales@urritravels.example` | Sales Manager |
| `consultant@urritravels.example` | Travel Consultant |
| `operations@urritravels.example` | Operations |
| `reservations@urritravels.example` | Reservations |
| `finance@urritravels.example` | Finance |
| `marketing@urritravels.example` | Marketing |
| `support@urritravels.example` | Support |

- Agent portal: `agent@partner.example`
- Supplier portal: `seabreeze@supplier.example`
- Customer portal: `ishita.roy@customer.example`. Customers sign in with a one-time code. On a local install with no email or SMS connected, the code is shown on the screen.

### Start with your own data

This deletes the demo data and creates one administrator. The login is printed at the end; to choose it, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` first.

```bash
npm run reset -- --empty
```

## Sandbox and live services

Until you add your own accounts, messages, calls, payments, flight search and the hotel bed bank run in a **sandbox**: every screen and flow works, but nothing leaves your computer and no money moves. A yellow bar in the app says so.

Add your keys under **Settings > Integrations**. Each service switches to live on its own.

| Service | Works with |
|---|---|
| WhatsApp messages and calls | Meta WhatsApp Cloud API |
| Email, both ways | Any SMTP and IMAP mailbox |
| SMS | Twilio, or any HTTP gateway |
| Phone calls, menu and recording | Twilio Voice |
| Online payments | Stripe or Razorpay |
| Leads | Facebook and Instagram Lead Ads, Google Ads forms, or your own site through the API key |
| Flights | Duffel |
| Hotel bed bank (search only) | Hotelbeds |

**The live connections have not been tested against real accounts.** They are written to each provider's documentation and the incoming events are checked for signatures, but try each one with test keys before you rely on it.

Webhooks, lead ads and customer links need a public `https://` address. Set `BASE_URL` in `.env` to it.

## Good to know

- **Check the numbers.** Tax rules, exchange rates and visa checklists in the demo are examples, not advice. Set your own under Settings before you invoice anyone.
- **Phone app.** The CRM installs from the browser menu ("Add to Home Screen"). There is no App Store or Play Store app. Phones need an `https://` address to install it and get notifications.
- **Calendar.** Each person gets a private calendar link for Google, Outlook or Apple Calendar, plus "Add to calendar" buttons. It is one way: changes in the calendar do not come back.
- **Microsoft 365 mail** often blocks password sign-in for SMTP and IMAP. Use a mailbox that allows it.
- **Maps** load from OpenStreetMap and need an internet connection.

## Your data

Everything is in the `data` folder: the database, uploaded files, the encryption key and daily backups. Copy the whole folder to move or back up the CRM. The daily backups hold the database, not the uploaded files. A backup is of no use without `data/secret.key`, so keep a copy of that file somewhere safe.

To restore a backup, stop the app, rename the file from `data/backups` to `data/urri.db`, delete `urri.db-wal` and `urri.db-shm` if they exist, and start again.

## Settings

Copy `.env.example` to `.env` to change the port, public address, data folder or HTTPS certificate.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Build if needed, then run |
| `npm run dev` | Run with live reload while editing the code |
| `npm test` | Run the automated tests on a temporary database |
| `npm run reset` | Delete all data and load the demo again |

## Code

- `server/`: Express API, SQLite database (`schema.js`), automation, PDFs, reports and integrations
- `client/`: React app for staff and the three portals
- `shared/`: pricing, constants and translations used by both
- `tests/`: end-to-end tests that start the real server
