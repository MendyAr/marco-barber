# מספרת מרקו מרציאנו · Landing page

A Hebrew (RTL) landing page for Marco Marciano's hair salon in Netanya (חפץ חיים 4).

The page has three jobs:
- Bring in customers: one-tap WhatsApp booking with a pre-written Hebrew message, and one-tap navigation in Waze or Google Maps.
- Show off Marco's work in a photo gallery.
- Let **only Marco** manage that gallery from his phone (upload, reorder, delete) with no technical knowledge.

- **Hosting:** Cloudflare Workers + static assets (free tier), with photo files in Workers KV and the gallery list in D1. Both are on the free plan, so no payment card is needed.
- **Admin login:** Google Sign-In, allowlisted to specific Gmail addresses. There are no passwords.
- **No framework or build step:** plain HTML/CSS/JS in `public/` and a small Worker in `src/`.

```
public/                 static site, served as-is
  index.html            landing page (gallery is injected server-side by the Worker)
  accessibility.html    accessibility statement (served at /accessibility)
  404.html
  admin/                photo manager (/admin/) + PWA manifest for the home-screen icon
  css/ js/ fonts/ assets/ vendor/Sortable.min.js
src/worker.js           routes: / (renders gallery), /api/*, /photos/*, /robots.txt, /sitemap.xml
src/auth.js             Google ID-token verification + signed session cookie
migrations/             D1 table for the gallery list and order
scripts/e2e.mjs         end-to-end test against the local dev server (uses installed Chrome)
scripts/render-assets.mjs  regenerates icons + the WhatsApp/Facebook preview image
tests/                  unit tests (auth, session renewal)
```

## How Marco's access works

1. `/admin/` shows a "Sign in with Google" button. Google sends back a signed ID token.
2. The Worker verifies the token (signature, issuer, audience, verified email). It then checks that the email is in the `ADMIN_EMAILS` secret.
3. If the email is allowed, the Worker sets an HttpOnly, Secure, SameSite=Strict session cookie, valid for 400 days and renewed on every visit. Every 3 months the photo manager asks for a fresh Google sign-in (with a "later" option), because Google deletes sign-in clients that go unused for 6 months.
4. Every write API checks that cookie and the request `Origin`. Everyone else can only read the public gallery.

To revoke someone's access, remove their address from `ADMIN_EMAILS`. Existing sessions stop working immediately.

Photos are resized in the browser before upload (1600px WebP plus a 640px thumbnail). Re-encoding also strips EXIF data, including GPS location. The server stores a file only if its bytes really are an image.

Free-plan limits are far above what a salon gallery needs. KV allows 1,000 writes a day, and each upload or delete uses 2. The site keeps up to 500 photos, which is about 50 MB of the 1 GB allowed.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars    # then edit ADMIN_EMAILS / SESSION_SECRET
npm run migrate:local             # creates the local gallery table (once)
npm run dev                       # http://localhost:8787
npm test                          # unit tests
node scripts/e2e.mjs              # full browser test (dev server must be running)
```

To sign in locally with Google, add `http://localhost` and `http://localhost:8787` to the OAuth client's JavaScript origins. Also add `http://localhost:8787/api/login/google` to its redirect URIs (see below). The e2e test doesn't need Google: it signs its own session cookie with the local `SESSION_SECRET`.

## First deployment (one-time setup)

### 1. Cloudflare
1. Create a free account at <https://dash.cloudflare.com>. No payment card is needed.
2. Log in from this folder and create the storage:
   ```bash
   npx wrangler login
   ```
   ```bash
   npx wrangler kv namespace create PHOTOS
   ```
   ```bash
   npx wrangler d1 create marco-barber
   ```
   Put the two IDs these print into `wrangler.jsonc`: `kv_namespaces[0].id` and `d1_databases[0].database_id`.
3. Deploy once to get the site address, which looks like `https://marco-barber.<your-subdomain>.workers.dev`:
   ```bash
   npm run deploy
   ```

### 2. Google sign-in
1. In <https://console.cloud.google.com>, create a project called "Marco Barber".
2. Open **Google Auth Platform**:
   - **Branding:** set the app name "מספרת מרקו מרציאנו" and a support email.
   - **Audience:** choose External, then **Publish app**. Only the basic profile and email scopes are used, so no Google review is needed.
   - **Clients → Create client → Web application:**
     - **Authorized JavaScript origins:** `https://marco-barber.<your-subdomain>.workers.dev`. For local testing, also add `http://localhost` and `http://localhost:8787`.
     - **Authorized redirect URIs:** `https://marco-barber.<your-subdomain>.workers.dev/api/login/google`. For local testing, also add `http://localhost:8787/api/login/google`.
3. Copy the **Client ID** into `wrangler.jsonc` → `vars.GOOGLE_CLIENT_ID`.

### 3. Secrets, then deploy again
```bash
npx wrangler secret put ADMIN_EMAILS
```
Enter Marco's Gmail and yours, comma-separated.

```bash
npx wrangler secret put SESSION_SECRET
```
Paste a random string. You can generate one with:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```
Then deploy again:
```bash
npm run deploy
```

### 4. Auto-deploy on every push
In the Cloudflare dashboard, go to **Workers & Pages → marco-barber → Settings → Builds → Connect** and pick this GitHub repo. Set the deploy command to `npm run deploy`, so new database migrations are applied too. From then on, every push to `main` deploys automatically. The secrets set above stay in place.

## Adding a custom domain later

1. Buy the domain. For a `.co.il`, use an Israeli registrar; for a `.com`, Cloudflare Registrar sells at cost. Then add the domain to Cloudflare.
2. In **Workers & Pages → marco-barber → Settings → Domains & Routes → Add → Custom domain**, add the domain. SSL is automatic.
3. In the Google OAuth client, add the new origin and the new `…/api/login/google` redirect URI.
4. Set `SITE_URL` in `wrangler.jsonc` to the new address, so canonical and share links use it. Then deploy.

## Getting more customers (outside the code)

- **Claim the Google Business Profile.** It's currently unclaimed and has no website: <https://maps.app.goo.gl/DRBS4HDvSxffXs826>.
  - Open the listing and choose "Claim this business". Google verifies by phone, video or postcard.
  - Then add the website link, the services and photos.
  - This is the single biggest exposure win.
- Put the website link in his WhatsApp Business profile, Instagram and Facebook bios.
- Ask happy customers for a Google review. The reviews section links straight to the listing.

## Still to confirm with Marco

- He's happy with the two Google review quotes shown, and with the WhatsApp message wording (`public/js/site.js`).

---

## מדריך קצר למרקו

**כניסה לניהול התמונות**
1. פותחים בטלפון את כתובת האתר ומוסיפים בסוף `/admin`.
2. לוחצים **"התחברות עם Google"** ובוחרים בחשבון הג'ימייל שלך.
3. נשארים מחוברים כחצי שנה, אז לא צריך להתחבר כל פעם.

**שמים קיצור דרך על מסך הבית (פעם אחת)**
- **אנדרואיד (Chrome):** תפריט ⋮ ← "הוספה למסך הבית".
- **אייפון (Safari):** כפתור השיתוף ⬆️ ← "הוספה למסך הבית".

מעכשיו יש בטלפון אייקון **"הגלריה שלי"**, שנפתח כמו אפליקציה.

**מה עושים שם**
- **להוסיף תמונות:** לוחצים על הכפתור הגדול **"הוספת תמונות"** ובוחרים תמונה אחת או כמה מהגלריה, או מצלמים. התמונות עולות לאתר מיד.
- **לשנות סדר:** התמונה הראשונה ברשימה היא הראשונה באתר. לוחצים על החצים ⬆️ ⬇️, או לוחצים לחיצה ארוכה על תמונה וגוררים אותה.
- **למחוק:** לוחצים על פח האשפה 🗑️. התחרטת? לוחצים **"ביטול"** בהודעה שמופיעה למטה (יש כמה שניות).

אין כפתור "שמירה": כל שינוי נשמר ומופיע באתר מיד.
