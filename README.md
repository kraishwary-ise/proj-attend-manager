# Daymark

Run `npm ci`, `npm test` and `npm start` with Node.js 22. Open http://127.0.0.1:3000. Local development uses the existing `daymark.sqlite` file and the computer's time zone. Keep the development server on loopback. Local setup assumes a trusted computer.

## Commute impact

The user dashboard estimates quarterly driving emissions and fuel saved. On smaller screens, expand **Commute** above the calendar. Set the daily **round trip** in kilometres and adjust the fuel and mileage. The starting values are 20 km, petrol and 15 km/L. Settings are stored per username in this browser and apply across quarters.

**Actual** counts workdays through today. **Full quarter** adds future plans and defaults. Any office visit counts as one round trip, including half-days. Working from home avoids one trip relative to driving every workday. Implicit WFH counts, so correct missing attendance for accurate estimates. Full leave days and holidays count as neither. These estimates use tailpipe CO₂ only, with rounded [EPA fuel factors](https://www.epa.gov/greenvehicles/greenhouse-gas-emissions-typical-passenger-vehicle) of 2.35 kg/L for petrol and 2.69 kg/L for diesel. They exclude fuel production and home energy use.

**AI outlook** uses a local Bayesian weekday model to estimate trips on future days without plans or explicit month defaults. It learns from current-quarter office and home days, including defaulted days. Each weekday rate is smoothed with two observations at the overall office rate. It needs at least five workdays and one explicit work entry or work default. Until then, the panel shows a commute tip. This estimate never changes attendance, plans or WFO targets. No external AI service receives user data.

## Email, reminders and announcements

### Gmail on localhost and Vercel

Enable Google 2-Step Verification and create a [Google App Password](https://myaccount.google.com/apppasswords) for Daymark. Use a dedicated sender account for small groups. Gmail imposes sending limits, and large broadcasts can exceed the function timeout.

For local development, put these settings in `.env.local` in the project root. Fill in your Gmail address and 16-character App Password. Never use your normal Google password. Keep the file private. Git and Vercel ignore it.

```dotenv
EMAIL_PROVIDER=gmail
SMTP_USER=
SMTP_PASS=
```

Restart `npm start` after changing the file. Shell environment variables take precedence. Open http://127.0.0.1:3000 and use **Email settings** to verify an existing account or **Sign up with email** for a new one. Delivery is real, so use a mailbox you control. Local email links open on the machine running Daymark. Keep the server running and open the link on that machine.

On Vercel, enter the same three settings separately under **Project Settings → Environment Variables → Production**, mark `SMTP_PASS` sensitive and redeploy. Keep `APP_ORIGIN` set to the deployed HTTPS origin. Local and hosted accounts are separate. Gmail defaults to `smtp.gmail.com` on port 465 with TLS. Port 587 with `SMTP_SECURE=false` requires STARTTLS. The sender defaults to the authenticated Gmail address. Remove any old Resend `EMAIL_FROM` override when switching.

If delivery fails, search Vercel **Runtime Logs** for `Daymark mail failure`. The entry includes only the provider, failure category and numeric status (0 when no status is available). For Gmail 535, check the production `SMTP_USER` and Google App Password, then redeploy. For connection setup timeouts, Daymark tries the other encrypted Gmail port once. It does not retry authentication failures or uncertain submissions.

### Resend and delivery settings

Existing deployments default to Resend when `EMAIL_PROVIDER` is absent. Verify a sending domain and configure `RESEND_API_KEY` and `EMAIL_FROM`. The Resend test sender only reaches the account owner. Disable click tracking for authentication emails so private links remain intact. Each recipient counts toward provider quotas.

### Using email features

Gmail and Resend deliver both HTML and plain-text versions. The welcome email doubles as the signup verification email. The templates use inline styles and no remote images. Account emails include a copyable link in case the button does not work.

- After initial setup, select **Sign up with email**. Open the verification link within 30 minutes, then choose a username and password. Daymark signs you in as a regular user. Existing users can link an address in **Email settings** with their current password. Open the verification link while signed in to the same account.
- Sign in with your username or verified email. **Forgot password?** sends a single-use reset link to the verified address. Password resets sign out existing sessions.
- Setup creates the only administrator. Sign in as `admin` immediately after setup and select **Recovery key**. Save the generated key in a password manager. **Admin recovery** requires that key. Generate a replacement after using it. Email and the setup key cannot recover administrator access.
- **Import & export → Email PDF** sends the selected quarter or all saved records to your verified address. Reminders are off by default. Enable Monday or first-of-month reminders in **Email settings**. When both fall on the same day, you receive one message. The dashboard and reminders show how much more WFO credit your plan needs to reach 60%.

Set `CRON_SECRET` for scheduled delivery. The hosted job checks the date in `APP_TIMEZONE` and records successful deliveries. If a run fails, retry the authenticated job on the same local day. An interrupted run can leave a pending delivery for two minutes. Local development has no automatic scheduler.

Administrators can post announcements for everyone to read in the app and optionally email them to all verified user addresses. Announcement content and reminder/report emails may contain attendance-related personal data; use an appropriate retention and privacy policy.

## Reports and migration

Sign in as a regular user and open **Import & export**. Choose the displayed quarter or all saved records. A PDF contains one page per month with weekday details, monthly defaults, shared holidays, actual and projected credit. All-record PDFs cover months with saved personal data, falling back to the current month for empty accounts. The PDF limit is 240 months.

Download JSON for migration. It contains saved attendance, future plans and monthly defaults, including personal entries underneath holidays. Keep downloads private. Back up the destination account first. Sign in there, select the JSON file, preview and confirm. Matching dates and monthly defaults are replaced together. Unrelated data remains. Expired plans are skipped. Shared holidays, credit settings, account credentials and sessions do not transfer. Destination rules determine the refreshed totals. Only Daymark JSON files up to 2 MB are accepted. For larger exports, move one quarter at a time.

## Deploy to Vercel

1. Create a dedicated hosted [Turso database](https://docs.turso.tech/cloud) close to the Vercel function region. Create a database-scoped read/write token. The application creates its tables on first use. Production starts empty. Local accounts, attendance, and sessions are never uploaded by the app.
2. Use only this app folder as the Vercel project root. If your Git repository includes unrelated personal files, deploy from this directory with the CLI or use a separate private repository containing only the app. Never publish a home directory. Use the **Other** framework preset, Node.js 22, default install command, no build command, and `public` as the output directory. Vercel serves the static files and runs `api/gateway.js` as a Node function. Do not run `npm start` on Vercel.
3. Set the following under **Project Settings → Environment Variables** for **Production**. Use a separate isolated database, domain and secrets for any preview that needs real authentication. Without configuration the API returns 503.

| Name | Value |
| --- | --- |
| `APP_ORIGIN` | Exact canonical HTTPS origin such as `https://your-project.vercel.app`, without a trailing slash or path. Other hostnames are rejected. |
| `TURSO_DATABASE_URL` | The database URL from Turso, e.g. `libsql://your-db.turso.io` |
| `TURSO_AUTH_TOKEN` | Database token. Mark sensitive. |
| `DAYMARK_SETUP_KEY` | A unique high-entropy secret of at least 32 characters. Generate with `openssl rand -hex 32` locally and mark sensitive. Required only for initial setup. |
| `APP_TIMEZONE` | IANA time zone for the attendance cutoff, default `Asia/Kolkata` |
| `EMAIL_PROVIDER` | `gmail` or `resend` (default). |
| `SMTP_USER` | Gmail sender address for Gmail delivery. |
| `SMTP_PASS` | Google App Password for Gmail delivery. Mark sensitive. |
| `RESEND_API_KEY` | Resend only. Mark sensitive. |
| `EMAIL_FROM` | Required for Resend. Optional for Gmail if using an authorized sender alias. |
| `CRON_SECRET` | Unique high-entropy secret of at least 32 characters for the scheduled reminder endpoint. Generate with `openssl rand -hex 32` and mark sensitive. |

4. Deploy from the Vercel dashboard or run `npx vercel --prod` from this directory after linking and configuring the project. If the final domain changes, update `APP_ORIGIN` and redeploy. Redirect alternate domains to the canonical domain. Restrict preview and old deployment access in Vercel.
5. Open the canonical HTTPS URL. Enter the private setup key, a personal username, and two different passwords of at least 15 characters. The administrator username is `admin`. Remove the setup key from Vercel after initialization and redeploy. The database also blocks a second setup. Never put the key in a URL, source file or public environment variable.
6. Before inviting users, verify login and logout, create a test user as admin, save attendance and check it after a redeploy. If email is enabled, test signup, email verification, password recovery, a PDF email, and one reminder in a non-production account. Vercel invokes `/api/cron` daily at 04:00 UTC and supplies `Authorization: Bearer $CRON_SECRET`; do not expose that endpoint elsewhere. Check that another account cannot see the entry. Verify your provider's backup retention, test restoring to an isolated database, configure Vercel Firewall limits for `/api/gateway` and enable usage alerts. Enable MFA on Vercel, Turso and Resend accounts.

## Security and operations

- Hosted requests use HTTPS and an exact host allowlist. Writes require a matching browser Origin and JSON. Session cookies are host-only, Secure, HttpOnly and SameSite=Strict. Session identifiers are stored as hashes. Sessions expire after 30 minutes without active requests or 12 hours overall. Passive calendar refreshes do not extend sessions.
- New passwords use salted scrypt. Existing local accounts can sign in with their previous password and upgrade via **Change password**. Password changes revoke all sessions. User password recovery uses a single-use, 30-minute email link. Email links and administrator recovery keys are stored only as hashes. Generating a new administrator recovery key invalidates the previous key. Use a password manager for all credentials and recovery keys.
- Login limits use shared 15-minute windows of 10 attempts per username and 40 per client IP including setup. Vercel must supply the trusted client IP. Avoid custom reverse proxies without reviewing forwarded headers. Edge rate limiting protects the function and database from request floods.
- The `audit` table records login outcomes, password changes, account creation, and attendance and admin mutations. Older audit events are pruned after 90 days on successful login. Restrict database access because it contains personal data. Configure retention and backups to meet your own requirements. Expired plans are excluded from calculations. Monthly defaults still apply.
- Keep secrets outside Git. Rotate the database token in Turso and Vercel, redeploy and revoke the old token. Use `npm audit --omit=dev` and `npm test` before releases. Tests use isolated local databases. They do not validate a live Turso account, Vercel routing, or provider security settings.
