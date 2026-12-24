# DOMA WhatsApp listings bot

The WhatsApp bot for [DOMA.ng](https://github.com/Mofe-jr/DOMA-). It reads property posts in the WhatsApp groups you approve, turns each **rental** into a DOMA listing waiting for your review, and messages the agent a private link to manage their listings.

It is built on BUYSELL's Bot 2 (`whatsapp-vision-collector`) and keeps its proven parts: Baileys with the same stability patches, an encrypted WhatsApp session in Supabase, per-agent intake queues, a durable Supabase job queue with leases and retries, photo/description buffering, video transcription and Vision for photo-only posts. The parser reads property posts instead of products.

## What happens to a post

1. An agent posts in an approved group, for example photos plus *"Self contain at Ekosodin, rent 250k p.a., agreement 25k, borehole & prepaid meter"*.
2. The bot waits a few seconds for the rest of the post (photos and their caption often arrive separately; a rent sent up to 10 minutes later is still joined to its photos), compresses the photos and stores them (Supabase Storage, or Cloudinary if configured).
3. It reads the post with Groq: **kind** (rent, sale, shortlet, request, other), rent and billing period (it picks the rent, never the agency/agreement/caution fees or the total), type (house / student / store), what is let, features, area, campus. Photo-only posts and flyers go to the Vision model. Without a Groq key, captioned posts are still read by built-in rules.
4. The `whatsapp-listing-action` Edge Function works out the state, area, campus and map position (from the post, else the group's default location) and creates the listing in `public.listings` with `is_active = false`. If the poster's number belongs to a KYC-verified DOMA agent, the listing is linked to their agent record.
5. The agent gets a WhatsApp message with their listings link (`manage.html?catalog=…`), where they can edit, mark rented or remove.
6. You review it in **admin.html → WhatsApp** (the original post is shown next to it) and put it live.

Only rentals are listed. Sales, shortlets, requests ("I need a self con…") and chat are skipped, and so is any rent under ₦5,000 (`WHATSAPP_MIN_RENT`). A property with no rent is kept as "needs price" and is listed if the agent sends the rent later.

### Agent commands (direct message to the bot)

| Message | Effect |
|---|---|
| `RENTED` (or `TAKEN`, `LET`, `SOLD`) | Takes their latest listing off DOMA as rented |
| `DELETE` (or `REMOVE`) | Removes their latest listing |
| `LINK` | Sends their listings link again |
| `HELP` | Explains the bot |

The bot answers nothing else, so ordinary chats are left alone.

## What is in this repository

| Path | What it is |
|---|---|
| `*.js`, `package.json`, `render.yaml` | The bot (a Node 20 web service for Render) |
| `supabase/functions/whatsapp-listing-action/` | The Edge Function the bot, agents and admins talk to |
| `supabase/supabase_whatsapp_bot.sql` | The bot's tables, queue, storage bucket and agent matching |

The pages people use live in the DOMA site repository ([Mofe-jr/DOMA-](https://github.com/Mofe-jr/DOMA-)): `manage.html` (agents' listings link), the **WhatsApp** tab in `admin.html`, and `whatsappAction()` in `config.js`. Deploy those with the site.

## Setting it up

### 1. Database

In the Supabase SQL Editor, run DOMA's `supabase_schema.sql` (if you have not already), then `supabase/supabase_whatsapp_bot.sql` from this repository. Both are safe to run again.

Make sure your admin account has the admin role (sign up on the site first, then in the SQL Editor):

```sql
update public.profiles set role = 'admin' where email = 'YOUR-ADMIN-EMAIL';
```

### 2. Edge Function

The function is one file, `supabase/functions/whatsapp-listing-action/index.ts`. Deploy it either way:

**Supabase dashboard:** Edge Functions → **Deploy a new function → Via Editor**, name it exactly `whatsapp-listing-action`, paste the whole of `index.ts`, and deploy. Then open the function's settings and switch off **Enforce JWT Verification**. Add the secrets below under Edge Functions → **Secrets**.

**Supabase CLI**, from this repository's root:

```bash
supabase functions deploy whatsapp-listing-action --no-verify-jwt --project-ref woodsdwveicynllmxbnn
supabase secrets set --project-ref woodsdwveicynllmxbnn \
  WHATSAPP_INGEST_SECRET=<long random secret> \
  PUBLIC_SITE_URL=https://your-doma-site.example \
  WHATSAPP_DEFAULT_STATE=Edo
```

Generate the secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Also set `CLOUDINARY_CLOUD_NAME` to the bot's Cloudinary cloud name: DOMA only accepts video links from that account, and drops the others. Optional: `WHATSAPP_MIN_RENT` (default 5000) and `CLOUDINARY_ALLOWED_CLOUD_NAMES` (extra Cloudinary accounts, comma-separated). `WHATSAPP_DEFAULT_STATE` is the state used when neither the post nor the group says where the property is.

`--no-verify-jwt` is needed because the bot and agents authenticate with their own credentials (the ingest secret, private link tokens); admin actions check the signed-in user's role themselves.

### 3. The bot on Render

Create a **Web Service** from this repository. Either runtime works: Render picks **Docker** because of the `Dockerfile`, or choose **Node** with build command `npm ci` and start command `npm start`. Plan: Free.

Then open the service's **Environment** and add:

| Setting | Value |
|---|---|
| `WHATSAPP_INGEST_SECRET` | The same secret as the Edge Function (required) |
| `WHATSAPP_AUTH_ENCRYPTION_KEY` | 32 random bytes as 64 hex characters (required). Keep it: changing it unlinks the bot |
| `PAIR_PAGE_PASSWORD` | A password for the `/pair` page |
| `PUBLIC_SITE_URL` | The DOMA website address, for the links agents get |
| `GROQ_API_KEY` | From [console.groq.com/keys](https://console.groq.com/keys), to read photo-only posts |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | From Cloudinary → Settings → API Keys. Videos go there |

Everything else has a default: DOMA's Supabase address and public key, the bot number **2348080302256** (0808 030 2256), phone-code linking, and, on Render, keeping the WhatsApp session in Supabase so deploys don't unlink the bot. If a required setting is missing, the log says exactly which ones under `DOMA bot cannot start`.

Creating the service from `render.yaml` (**New → Blueprint**) fills in the same defaults and asks for the rest. Add the service URL to UptimeRobot (every 5 minutes) so the free plan stays awake.

### 4. Link WhatsApp (phone-number code)

1. Open `https://<your-service>.onrender.com/pair` and sign in with `PAIR_PAGE_PASSWORD` (any user name). The page (and the Render logs) shows an 8-character code.
2. On the phone with WhatsApp for **0808 030 2256**: **Settings → Linked devices → Link a device → Link with phone number instead**, and type the code within 60 seconds.
3. The page changes to *"DOMA bot is connected ✓"*.

**Get a new code** asks for a fresh code when one expires. **Start linking again with fresh keys** is the last resort after several refused codes. Neither touches a linked session.

If WhatsApp keeps answering *"Couldn't link device"* (BUYSELL saw this with phone-number codes in November 2026), switch to QR: set `WHATSAPP_PAIRING_METHOD=qr`, open `/pair` and scan the QR code from **Linked devices → Link a device**. Or link from a computer:

```bash
cp .env.example .env          # fill it in
npm ci
npm run pair-code             # or: npm run pair-qr
npm run upload-session -- --replace
```

Suspend the Render service while doing this: two copies on one session unlink each other.

### 5. Groups

Add 0808 030 2256 to your property groups. Within a minute they appear in **admin.html → WhatsApp → WhatsApp groups**, switched off. Switch on the ones to import from, and give each a default state and area (e.g. *Edo* / *Ugbowo, Benin City*) so posts that only say "Ekosodin" land in the right place. Only switched-on groups are read; others are ignored without downloading anything.

## Photos and videos

**Videos go to Cloudinary.** Cloudinary streams them on DOMA, and Vision reads frames from the start, middle and end of each video, so a captionless video tour can still become a listing. A property posted with only videos gets the video's opening frame as its listing photo. Videos up to `MAX_VIDEO_BYTES` (16MB) are taken; bigger ones are skipped.

**Photos go to DOMA's Supabase Storage** bucket `whatsapp-media` (created by the SQL file) through the Edge Function, resized to 1280px JPEG first. Photos over `MAX_MEDIA_BYTES` (2MB) are skipped. Set `CLOUDINARY_IMAGES=true` to send photos to Cloudinary too.

For videos to reach Cloudinary, set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` on the bot, **and** `CLOUDINARY_CLOUD_NAME` as a Supabase Edge Function secret. If the bot logs `DOMA refused … photo/video link(s)`, that secret is missing or different. Without Cloudinary settings, videos go to Supabase too, limited to 2MB, with only WhatsApp's small preview image for Vision.

## Health check

`GET /` returns JSON: WhatsApp connection, bot number, linking method, approved groups, queue sizes. `/pair/status` shows whether the bot is linked (the code itself only with the password).

## Development

```bash
npm ci          # also applies the Baileys patches (scripts/patch-baileys-message-ack.js)
npm run check   # syntax check
npm test        # parser, messages, session store, phone lookup, pairing page, Edge Function rules
```

`npm ci` keeps Baileys at 6.7.24 from `package-lock.json`; the postinstall patch only matches that release.

## Session safety

The WhatsApp session is full access to the bot's account. It is encrypted (AES-256-GCM) before it leaves the bot, Supabase only stores ciphertext, and only the Edge Function can read the table. Never commit a `wa_*session*` folder or share `WHATSAPP_AUTH_ENCRYPTION_KEY`. Run one copy of the bot per session. If WhatsApp reports repeated `Bad MAC` errors, unlink the bot from the phone; it clears its session and shows a new code on `/pair`.
