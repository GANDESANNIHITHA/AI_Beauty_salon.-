# Applettek Beauty: salon booking with an AI receptionist

A booking website for salons, spas and beauty pros. Customers find the places nearest to them, compare services and prices, and book online, in the AI chat or by phone. Every booking sends the customer a WhatsApp confirmation and alerts the salon owner on their dashboard and on WhatsApp. Salon owners sign up, add their salon, and go live once the site admin approves it.

Built by Applettek. Python (Flask) backend, plain HTML/CSS/JS frontend, SQLite database.

## Run it

You need Python 3.10 or newer.

```powershell
python -m pip install -r backend/requirements.txt
python backend/app.py
```

Then open **http://localhost:8080**.

In VS Code, press **F5** and pick **Run website + open Chrome**. *Terminal > Run Task* has **Install Python packages**, **Start salon server** and **Run conversation tests**.

| Page | Address |
| --- | --- |
| Find salons near you (search + map) | http://localhost:8080/ |
| A salon's page | http://localhost:8080/salon/bella-salon |
| Services & prices near you | http://localhost:8080/services.html |
| Online booking | http://localhost:8080/booking.html?salon=bella-salon |
| AI receptionist chat | http://localhost:8080/chatbot.html |
| Log in / sign up (customers and owners) | http://localhost:8080/login.html |
| My bookings (customers) | http://localhost:8080/account.html |
| For salon owners | http://localhost:8080/owners.html |
| Owner dashboard and site admin | http://localhost:8080/dashboard/ |

## Who uses it

**Customers** search by ZIP code, city or "use my location" and see the nearest salons first, on a list and a map, filtered by category (hair, facials & skin, spa & massage, nails, makeup & beauty, bridal & events, barber). They can book without an account; with one, the booking form fills itself in and *My bookings* shows every appointment at every salon plus the WhatsApp messages sent to them, and lets them cancel.

**Salon owners** sign up at *For salon owners*, then the dashboard walks them through adding their salon: details and WhatsApp number, map location (address lookup or "use my current location"), opening hours, services picked from a catalog of 37 beauty services with their own prices and lengths (plus their own custom services), and their team. The salon is listed only after the site admin approves it. Their dashboard has:

- **Booking alerts**: every booking, change and cancellation made online or by the AI, live (with a pop-up and a bell count), and the same alerts as sent to their WhatsApp
- overview, appointments calendar (add, move, cancel), call history, AI call summaries, customers, follow-ups and booking analytics
- **Salon settings**: details, location, policies, hours, services and prices, team
- **Receptionist & WhatsApp**: greeting, transfers, calendar online/offline, every WhatsApp message sent

**The site admin** logs in at the same dashboard address and sees *Salon approvals*: approve, decline or pause salons, with an optional note. The owner hears about it on the dashboard and on WhatsApp. *Reset demo data* is here too.

### Demo accounts

The sample data has seven salons around Springfield, IL (six live, one waiting for approval), a sample customer and a site admin. While the demo passwords are unchanged, the login pages show one-click demo logins. The values come from `.env` (`OWNER_EMAIL`/`OWNER_PASSWORD` for Bella Salon, `DEMO_OWNER_PASSWORD` for the other owners, `DEMO_CUSTOMER_PASSWORD`, `ADMIN_EMAIL`/`ADMIN_PASSWORD`), with defaults in `backend/sample_data.py`. Set `DEMO_MODE=off` to hide the demo buttons.

## Project layout

```
Applettek_AI_Salon_Receptionist/
├── frontend/                 customer website (served at /)
│   ├── index.html            find salons: search, categories, list + map
│   ├── salon.html            one salon: services & prices, team, hours, map
│   ├── services.html         all services and the price range near you
│   ├── booking.html          online booking with a WhatsApp confirmation
│   ├── chatbot.html          chat with a salon's AI receptionist
│   ├── login.html            log in / sign up (customer or salon owner)
│   ├── account.html          a customer's bookings and WhatsApp messages
│   ├── owners.html           for salon owners: how listing works
│   ├── contact.html          contact form
│   ├── css/ style.css (shared), booking.css, chatbot.css, dashboard.css
│   └── js/  script.js (shared helpers, login state), home.js, salon.js,
│            booking.js, chatbot.js, login.js, account.js
├── backend/
│   ├── app.py                Flask server and all API routes, logins and roles
│   ├── database.py           SQLite storage, accounts and sessions, live-update events
│   ├── models.py             service catalog, categories and the database schema
│   ├── sample_data.py        the demo salons, accounts, calendars and history
│   ├── booking.py            booking rules: create / move / cancel, customer list
│   ├── ai_receptionist.py    the receptionist: conversation flow, language understanding, Gemini tools
│   ├── test_receptionist.py  end-to-end conversation tests
│   └── requirements.txt
├── dashboard/                owner dashboard and site admin (served at /dashboard/)
│   ├── admin.html            login, salon setup, admin approvals, dashboard views
│   ├── dashboard.js          the owner dashboard
│   ├── salon-editor.js       salon setup and Salon settings
│   ├── site-admin.js         salon approvals
│   └── dashboard.css
├── integrations/
│   ├── whatsapp.py           WhatsApp Cloud API (simulated without keys)
│   ├── notify.py             who gets which message for each booking event
│   ├── geo.py                distances and address lookup
│   ├── gemini.py             Google Gemini (optional conversation engine)
│   ├── calendar.py           dates, opening hours, availability rules
│   ├── phone.py              Twilio voice webhooks (real phone line)
│   └── sms.py                Twilio text messages
├── .env                      settings and keys (never commit this)
└── README.md
```

`data/beauty.db` is created on first run with the sample data. The site admin's **Reset demo data** restores it. `archive/` keeps the earlier Node.js version and the old pages for reference; they are not used.

## WhatsApp messages (Meta WhatsApp Cloud API)

Without keys, every message is recorded as "simulated" and shown in full: on the customer's booking confirmation and *My bookings*, and on the owner's dashboard. To send real messages:

1. In [Meta for Developers](https://developers.facebook.com/), create an app with the WhatsApp product and add a business phone number.
2. Put its details in `.env`:
   ```
   WHATSAPP_TOKEN=...               # a permanent System User access token
   WHATSAPP_PHONE_NUMBER_ID=...     # the phone number ID (not the number itself)
   WHATSAPP_API_VERSION=v27.0
   ```
3. **Templates.** WhatsApp only lets a business start a conversation with an approved template. Plain text messages (the default) reach only people who wrote to your number in the last 24 hours, which is fine for testing with your own phone. For real customers, create a *Utility* template in WhatsApp Manager whose body is a single variable, `{{1}}`, get it approved, and set:
   ```
   WHATSAPP_TEMPLATE=booking_update
   WHATSAPP_TEMPLATE_LANG=en_US
   ```
   The full message text is then sent as that variable.

Who gets what:

| Event | Customer | Salon owner |
| --- | --- | --- |
| Booked online, in the chat or by phone | ✅ confirmation with date, time, address, ref | 🔔 dashboard alert + WhatsApp |
| Moved or cancelled (by the customer or the AI) | 🔁 / ❌ update | 🔔 dashboard alert + WhatsApp |
| Booked, moved or cancelled by the salon on the dashboard | update (the "send WhatsApp" box) | no alert (they did it) |
| Salon approved, declined or paused | | dashboard + WhatsApp |

Customers can turn WhatsApp off on the booking form or in their account. Owners set the alert number in Salon settings.

## Location

Distances are straight-line miles. Search uses, in order: the visitor's device location (if they allow it), a built-in table of Springfield ZIP codes and towns, then [OpenStreetMap Nominatim](https://nominatim.org/) for any other US address (one request a second, cached). Set `GEOCODER_USER_AGENT` to your site's name and contact as Nominatim's usage policy asks, or `GEOCODER=off` to use only the built-in table. Maps use Leaflet with OpenStreetMap tiles.

## The AI receptionist

Every salon gets its own receptionist on the website chat (and on a phone line, if the salon's Twilio number is set). It knows that salon's services, prices, team, hours and policies, and talks the right way for the business ("therapist" at a spa, "barber" at a barbershop). It can:

- book, offering only times that are free for the right person (service length, working days, a 15-minute buffer and opening hours are respected)
- reschedule or cancel, after finding the booking by phone number and checking the name on it
- answer questions about prices, hours, location, parking and walk-ins, and say plainly when the salon doesn't offer something
- send the WhatsApp confirmation and the owner alert for every booking, change and cancellation
- hand off complaints, group and bridal bookings, discount requests and "I want a person" to the team, with a summary on the dashboard's follow-ups

Two engines: **built-in rules** (default, no key) and **Google Gemini** (`GEMINI_API_KEY`, `GEMINI_MODEL` in `.env`). Gemini holds the conversation but works the calendar only through the salon's tools, with the same rules as everything else; if it can't be reached, the built-in rules carry on.

## Real phone calls (Twilio)

Add `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `SALON_STAFF_PHONE` (where transfers go) to `.env`. Put each salon's Twilio number in its Salon settings (*AI phone line*); in the Twilio console set that number's *A call comes in* webhook to `https://<your-server>/twilio/voice` (HTTP POST). Calls to a number no salon claims go to `DEFAULT_SALON` (default `bella-salon`). Twilio needs a public address; for local testing use a tunnel such as ngrok.

## Tests

```powershell
python backend/test_receptionist.py
```

Runs 23 full conversations against a throwaway database at several salons: booking, a slot taken mid-call, calendar offline, reschedule, cancel, failed verification, consultations, walk-ins, hours and parking, bridal party, complaint, transfer, price exception, side questions, and spa, barber, nail and bridal bookings.

## Deploy on Render

`render.yaml` describes the whole service, so Render can set it up from this GitHub repo.

1. Sign in at [render.com](https://render.com) (signing up with GitHub is easiest).
2. Choose **New > Blueprint**, connect GitHub, and pick this repository.
3. Click **Apply**. Render installs `backend/requirements.txt` and starts the site with gunicorn.
4. Open the `https://<name>.onrender.com` address it gives you.

- **Logins:** on Render the demo accounts get random passwords, so the one-click demo logins are hidden. Find the passwords in your service's **Environment** tab (`ADMIN_PASSWORD`, `OWNER_PASSWORD`, `DEMO_OWNER_PASSWORD`, `DEMO_CUSTOMER_PASSWORD`); the emails are the same as locally.
- **Optional keys:** add `GEMINI_API_KEY`, the Twilio keys or the WhatsApp keys in the **Environment** tab, then redeploy.
- **Free plan limits:** the service sleeps after 15 minutes without visitors (the next visit takes about a minute to wake it), and it has no permanent storage, so the database goes back to the sample data after every restart or deploy. To keep real bookings, use a paid plan with a disk (see the comments in `render.yaml`).
- Every push to `main` redeploys the site.

## Before going live

- Change every demo password in `.env` (`OWNER_PASSWORD`, `DEMO_OWNER_PASSWORD`, `DEMO_CUSTOMER_PASSWORD`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`), set `DEMO_MODE=off`, then use **Reset demo data** or delete `data/beauty.db` so the accounts are recreated. Better still, remove the sample salons and register real ones.
- Add the WhatsApp keys and an approved template.
- Serve it behind HTTPS with a production server (for example `waitress-serve --port=8080 backend.app:app`, behind a reverse proxy). `python backend/app.py` is the development server.
- Back up `data/beauty.db`.
