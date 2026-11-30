# Database for plain Postgres (Railway)

Everything about HMS Returnly's database: plain PostgreSQL 17+ (Railway runs 18; CI tests on 18).
`seed.sql` is synthetic demo data for local development only; `tests/` holds the database test suites
(`npm run test:db`).

| Path | What | Run as | When |
|---|---|---|---|
| `bootstrap/000_platform.sql` | Roles `anon`, `authenticated`, `app_user`, `app_owner`, `auth_service`; `auth.users`; `auth.uid()`; default grants on schema `public` | a superuser | once per new database (safe to repeat) |
| `migrations/0001…0008` | The original schema: tables, row-level security, workflow functions, stays, customer enquiries. (`004` is comments only and `008` has no storage policy: photo rules live in the app.) **Never edit an applied migration**: the runner records each file's SHA-256 and refuses changed files | `app_owner` | in filename order, after the bootstrap; `007` alone in its own transaction |
| `migrations/20261022000009_auth_tables.sql` | **Railway only.** Sign-in tables for Better Auth in schema `auth` (extends `auth.users`; adds `session`, `account`, `verification`, `rate_limit`), usable only by `auth_service` | `app_owner` | after re-running the bootstrap (it creates `auth_service`) |
| `migrations/20261024000010_staff_admin.sql` | **Railway only.** `add_staff_member()` and `set_staff_active()`: the only way the app can add a staff row or change access; each checks the caller is an active manager of the same hotel | `app_owner` | after 009 |
| `migrations/20261026000011_sign_in_guard.sql` | **Railway only.** `auth.sign_in_failures` (wrong-password lock per username) and `auth.users.blocked` (deactivated staff cannot sign in), kept in step by `set_staff_active()` | `app_owner` | after 010 |
| `migrations/20261030000012_hotel_setup.sql` | **Railway only.** First-time setup (`installation`, `setup_status()`, `complete_initial_setup()`: once only, all or nothing), `floors` + `rooms.floor_id`/`rooms.active`, `areas`, hotel contact and support details, `update_hotel_details()`, `update_staff_member()`. Additive; existing hotels get floors from their rooms, the default areas, and count as set up | `app_owner` | after 011 |
| `migrations/20261030000013_public_contacts.sql` | **Railway only.** `public_hotel_contacts()`: the hotel's phone, email, support hours and note for guests (no sign-in) | `app_owner` | after 012 |
| `migrations/20261101000014_daily_cleanup.sql` | **Railway only.** `run_daily_cleanup()` (replaces `pg_cron`: expired stays, closed enquiries past retention, expired sign-in records; never lost items), owner-only; every run recorded in `ops.job_runs`; `last_cleanup()` for managers. Run nightly by `scripts/daily-cleanup.mjs` (Railway cron service) | `app_owner` | after 013 |
| `migrations/20261103000015_public_rate_limits.sql` | **Railway only.** Per-visitor limits on the public pages (`hit_rate_limit()`, anon): 10 enquiries, 60 status checks, 30 replies per hour. Stores only a keyed hash of the visitor (never an IP) in `ops.rate_hits`; `run_daily_cleanup()` replaced to also remove windows older than a day | `app_owner` | after 014 |
| `migrations/20261103000016_reports_email_tracking.sql` | **Railway only.** Lost **and found** reports (`report_type`), the customer's confirmed email, and tracking links: `submit_customer_report()` returns the reference and a one-time token (only its SHA-256 is stored); `customer_report_status()` / `customer_report_reply()` accept reference + token while the report is open and for 30 days after it closes. `customer_name`/`booking_ref` optional for found reports only | `app_owner` | after 015 |
| `migrations/20261103000017_email_outbox.sql` | **Railway only.** Customer emails: `email_outbox` (queued by a trigger on `request_events`, in the same transaction; unique per event), `request_access_tokens` (a tracking token per email, SHA-256 only), `email_suppressions`. Managers read their hotel's log; sent by `scripts/email-dispatch.mjs` as `app_owner` | `app_owner` | after 016 |
| `migrations/20261104000018_staff_notifications.sql` | **Railway only.** In-app notifications for hotel staff: `staff_notifications` (written by a trigger on `request_events`: new report → managers; guest reply → managers + assigned support; assigned → that person), `staff_notification_reads` (read/unread per person), `mark_notifications_read()`. Row-level security: managers see their hotel's, anyone sees those addressed to them | `app_owner` | after 017 |
| `migrations/20261104000019_hotel_branding.sql` | **Railway only.** Hotel branding: `slug` (the hotel's address, /h/<slug>; existing hotels get their code in lower case), `brand_colour`, `brand_intro`, logo (`logo_key` in the photo bucket under <property>/brand/, `logo_version`). `update_hotel_branding()` / `set_hotel_logo()` for managers; `public_hotels()` / `public_hotel_logo()` for guests | `app_owner` | after 018 |
| `migrations/20261104000020_customer_data_access_log.sql` | **Railway only.** Audit log: `customer_data_access` records each time a staff member opens a customer's report (`log_report_view()`, at most once per person per report per 10 minutes; kept a year; the reference stays after the report is deleted). Managers read their hotel's log; nobody can change it from the app | `app_owner` | after 019 |
| `migrations/20261107000024_guest_contacts.sql` | **Railway only.** Guest contact record: `guest_contacts`, one row per email per hotel (key hotel + email, never duplicated), filled by a trigger on `customer_requests`, existing reports copied in once; removed by the daily clean-up once no report from that address is left (`purge_orphan_guest_contacts()`, added to `run_daily_cleanup()`). Records only, never used to send email. Managers read it (Settings → Guest contacts); opening it is logged in `guest_contact_views` (`log_contacts_view()`, 10-minute dedupe, kept a year) | `app_owner` | after 023 |
| `migrations/20261115000025_hotel_paths_email_heartbeat.sql` | **Railway only.** Hotel addresses are now `/<slug>` (no `/h/`): `_valid_slug()` also reserves the app's own top-level words (items, requests, staff, settings, account, notifications, branding, about, contact, privacy, terms, logout, signout); a hotel whose address became reserved gets `-hotel`. `last_email_dispatch()` (managers): when `email-dispatch` last ran against this database and how many emails wait; the job records each run in `ops.job_runs` (kept 2 days) | `app_owner` | after 024 |
| `migrations/20261128000026_guest_ack_timeline.sql` | **Railway only.** Guest acknowledgement: `customer_requests.guest_acknowledged_at` + `guest_acknowledgement_version`, set by `record_guest_acknowledgement()` (anon; in the same transaction as the report, with its own token, once, within 10 minutes). Guest view `_customer_view` gains `timeline`: status changes and times only (no notes, names or ids) | `app_owner` | after 025 |
| `migrate.mjs` | The runner: applies `migrations/` in order, one transaction per file, recording each file's SHA-256 in `ops.schema_migrations` | `app_owner` via `MIGRATION_DATABASE_URL` | every deploy (Phase 7 pre-deploy step) |

A change to the database is always a **new** migration file (additive: add tables, columns,
functions; never drop or rewrite data without an explicit decision). Comments in old migrations that
mention Supabase are history: they stay, because editing an applied file is refused.

## Local development database

```bash
npm run db:local:setup                                   # returnly_dev, with the DEMO hotel
npm run db:local:setup -- --database returnly_fresh --no-seed   # an EMPTY installation: rehearse first-time setup
```

`scripts/local-db-setup.mjs` does what Railway will: the bootstrap as a superuser, every migration
as `app_owner` with the runner, then the DEMO seed (synthetic data only). It refuses anything that is
not on this computer, never drops or empties anything, and on an existing database only applies new
migrations, so run it again after pulling new ones. It prints the three connection strings for
`.env.local`. Then create a login with `npm run create-staff` (it asks for the password twice).
The server is taken from `DATABASE_URL` in `.env.local` (e.g. port 5433), or set `LOCAL_PG_URL`.
With `--no-seed` the database has no hotel, so the app opens the first-time setup screen
(see `docs/INSTALL.md`).

## Running migrations

```bash
MIGRATION_DATABASE_URL=… npm run db:migrate               # plan only: lists pending files, changes nothing
MIGRATION_DATABASE_URL=… npm run db:migrate -- --apply    # apply them
```

The runner stops **before changing anything** if it is connected as anything other than `app_owner`
(a superuser would end up owning the tables), if the bootstrap has not been run, if an applied file was
edited or removed, if a new file sorts before one already applied, or if another run holds the lock.
Files with statement-level `DROP`, `TRUNCATE`, `DELETE` or `RENAME` also need `--allow-destructive`
(except `ALTER COLUMN … DROP NOT NULL` / `DROP DEFAULT`, which only relax a rule).
A file that fails is rolled back and not recorded. Applied files are never edited: fix forward with a new file.

## App code: src/lib/db

All queries go through `withStaff(userId, tx => …)` or `withAnon(tx => …)` from `@/lib/db`. Each call runs in one
transaction as `authenticated` (with the staff user id) or `anon`, so row-level security applies exactly as on Supabase.

- `tx.query(sql, params)` for parameterised SQL; `tx.rpc(fn, { p_name: value })` for workflow functions.
- Statements starting with `SET`/`RESET`, `set_config()`, and transaction control are refused before reaching the database.
- On start-up the pool checks it is logged in as `app_user` (not a superuser) and refuses to serve requests otherwise.
- `tests/db-guard.test.mjs` fails if any file outside `src/lib/db` switches roles or imports `pg`.
- Sign-in uses its own pool (`src/lib/db/auth-pool.ts`) logged in as `auth_service`; it refuses to start as any other role.

## Roles

| Role | Logs in | Used by | Can do |
|---|---|---|---|
| `app_owner` | yes | migration runner, scheduled jobs | owns every table and function; not a superuser; no BYPASSRLS |
| `app_user` | yes | the web app | nothing by itself; each request runs `SET LOCAL ROLE authenticated` or `anon` inside a transaction |
| `authenticated` | no | signed-in staff requests | what row-level security and the workflow functions allow |
| `anon` | no | public customer pages | the four public functions only |
| `auth_service` | yes | Better Auth (sign-in, sessions) | only the sign-in tables in schema `auth`; no hotel tables or functions; cannot switch roles |

Rules for application code:

- Always `BEGIN; SET LOCAL ROLE …; SELECT set_config('request.jwt.claim.sub', $1, true); …; COMMIT;`
- Never a session-level `SET ROLE` or `set_config(..., false)`: on a pooled connection it leaks
  one user's identity into the next request. `supabase/tests/platform.test.mjs` proves `SET LOCAL`
  does not leak.

Passwords for `app_user` and `app_owner` are set by hand when a database is provisioned
(Phase 7), never in files.

## Tests

`npm run test:db` runs the bootstrap and every migration as `app_owner`; with
`TEST_DATABASE_URL` set it also logs in as `app_user` to prove the rules above.
