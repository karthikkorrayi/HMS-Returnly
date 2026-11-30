// Run with: npm run test:db
// PR T: Resend delivery events (migration 027), called the way the webhook
// route calls them (as anon, after the signature check). Checks: an event is
// recorded once per delivery id; statuses never step back; bounces and spam
// complaints suppress the address for later emails; events for emails this
// database doesn't know change nothing; bad input is refused; managers see the
// status in Settings → Customer emails, guests can't read the event table;
// everything goes with the email. Both test databases.
import { openTestDb } from './test-db.mjs'
import { createDb } from '../../src/lib/db/core.ts'
import { returnlyTypes } from '../../src/lib/db/pg-types.ts'
import { submitReport } from '../../src/lib/requests/public-queries.ts'
import { loadEmailLog, shownStatus } from '../../src/lib/email-log.ts'
import { readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '')
const MIGRATION = '20261129000027_email_delivery_events.sql'
const { db, kind, urlFor, close } = await openTestDb('email_delivery')
console.log('database: ' + kind)
const real = kind !== 'PGlite'
let failures = 0
const pass = (m) => console.log('  ok   ' + m)
const fail = (m) => { failures++; console.log('  FAIL ' + m) }
const check = (cond, msg, detail = '') => (cond ? pass(msg) : fail(msg + (detail ? ' → ' + detail : '')))
const asOwner = (sql) => db.exec(`set role app_owner;\n${sql}\n;reset role;`)

await db.exec(readFileSync(`${ROOT}/db/bootstrap/000_platform.sql`, 'utf8'))
const files = readdirSync(`${ROOT}/db/migrations`).sort()
check(files.includes(MIGRATION), 'migration 027 is present')
for (const f of files.filter((f) => f <= MIGRATION)) await asOwner(readFileSync(`${ROOT}/db/migrations/${f}`, 'utf8'))
await asOwner(readFileSync(`${ROOT}/db/seed.sql`, 'utf8'))
const MGR = randomUUID(), MGR2 = randomUUID(), SUP = randomUUID(), HK = randomUUID(), OTHER = randomUUID()
await asOwner(`
  insert into auth.users (id) values ('${MGR}'), ('${MGR2}'), ('${SUP}'), ('${HK}'), ('${OTHER}');
  insert into public.properties (inn_code, name) values ('OTHER', 'Other Hotel');
  insert into public.staff (user_id, property_id, username, display_name, role)
    select u.id::uuid, p.id, u.un, u.dn, u.role::public.staff_role from public.properties p,
      (values ('${MGR}', 'mgr.gc', 'Mo', 'manager'), ('${MGR2}', 'mgr2.gc', 'Mia', 'manager'),
              ('${SUP}', 'sup.gc', 'Sam', 'support'), ('${HK}', 'hk.gc', 'Hana', 'housekeeping')) u(id, un, dn, role)
     where p.inn_code = 'DEMO';
  insert into public.staff (user_id, property_id, username, display_name, role)
    select '${OTHER}', id, 'other.gc', 'Olu', 'manager' from public.properties where inn_code = 'OTHER';`)

let pool
if (real) {
  const pg = (await import('pg')).default
  pool = new pg.Pool({ connectionString: urlFor('app_user'), max: 3, types: returnlyTypes })
} else {
  await db.exec('set role app_user')
  const client = { query: (q, p) => db.query(q, p).then((r) => ({ ...r, rowCount: r.affectedRows ?? r.rows.length })), release: () => {} }
  pool = { connect: async () => client }
}
const app = createDb(pool)
const A = (fn) => app.withAnon(fn)
const S = (who, fn) => app.withStaff(who, fn)
const errOf = async (fn) => { try { await fn(); return '' } catch (e) { return e.code ?? e.message } }
// Owner statements while app_user is the session role on PGlite.
const owner = async (sql) => { if (!real) await db.exec('reset role'); try { return await db.exec(`set role app_owner; ${sql}; reset role;`) } finally { if (!real) await db.exec('set role app_user') } }
const ownerQuery = async (sql) => {
  if (!real) await db.exec('reset role')
  try { await db.exec('set role app_owner'); return (await db.query(sql)).rows } finally { await db.exec('reset role'); if (!real) await db.exec('set role app_user') }
}
let booking = 0
const report = (o = {}) => ({ innCode: 'DEMO', reportType: 'lost', email: 'ann@example.com', emailConfirmed: true, itemName: 'Blue scarf',
  description: 'Blue wool scarf', category: null, colour: null, brand: null, location: null, date: null,
  customerName: 'Ann Guest', bookingRef: `BK-${++booking}`, whereabouts: null, ...o })



// A report creates its "received" email; pretend the sender handed it to Resend.
const R1 = await A((tx) => submitReport(tx, report({ email: 'bounce.me@example.com', acknowledged: true })))
const R2 = await A((tx) => submitReport(tx, report({ email: 'fine@example.com', acknowledged: true })))
const outbox = async (ref) => (await ownerQuery(`select o.id::int as id, o.status, o.delivery_status, o.delivery_detail, o.delivery_updated_at
  from public.email_outbox o join public.customer_requests r on r.id = o.request_id where r.reference = '${ref}' order by o.id limit 1`))[0]
const e1 = await outbox(R1.reference), e2 = await outbox(R2.reference)
check(e1 && e2, 'each report has a customer email row')
await owner(`update public.email_outbox set status = 'sent', provider = 'resend', provider_message_id = 'msg-one', sent_at = now() where id = ${e1.id};
             update public.email_outbox set status = 'sent', provider = 'resend', provider_message_id = 'msg-two', sent_at = now() where id = ${e2.id}`)
const ev = (svix, msg, type, detail = null) =>
  A(async (tx) => (await tx.query('select public.record_email_event($1, $2, $3, $4) as r', [svix, msg, type, detail])).rows[0].r)

console.log('\nAccepted, then what Resend reports')
check(shownStatus(await outbox(R2.reference)) === 'accepted', 'sent with no news yet shows "Accepted by Resend"')
check(await ev('msg_d1', 'msg-two', 'email.delivered') === 'recorded', 'delivered is recorded')
let r2 = await outbox(R2.reference)
check(r2.delivery_status === 'delivered' && r2.delivery_updated_at, 'the email now shows Delivered with a time')
check(await ev('msg_d1', 'msg-two', 'email.delivered') === 'duplicate', 'the same delivery id again is a repeat and changes nothing')
check(await ev('msg_late', 'msg-two', 'email.delivery_delayed') === 'recorded' && (await outbox(R2.reference)).delivery_status === 'delivered',
  'a late "delayed" does not step back from delivered')
check(await ev('msg_sent', 'msg-two', 'email.sent') === 'ignored' && (await outbox(R2.reference)).delivery_status === 'delivered',
  'events we do not track (email.sent) are noted but change nothing')

console.log('\nBounces and spam complaints stop future emails')
const sup = async (email) => (await ownerQuery(`select reason from public.email_suppressions
  where email_hash = encode(sha256(convert_to('${email}', 'UTF8')), 'hex')`))[0]?.reason ?? null
check(await sup('bounce.me@example.com') === null, 'not suppressed before')
check(await ev('msg_b1', 'msg-one', 'email.bounced', 'Permanent/General<script>') === 'recorded', 'bounce is recorded')
const r1 = await outbox(R1.reference)
check(r1.delivery_status === 'bounced' && r1.delivery_detail === 'Permanent/Generalscript', 'shows Bounced with a cleaned short code', JSON.stringify(r1))
check(await sup('bounce.me@example.com') === 'bounce', 'the address is suppressed (reason: bounce)')
check(await ev('msg_c2', 'msg-two', 'email.complained') === 'recorded' && (await outbox(R2.reference)).delivery_status === 'complained'
  && await sup('fine@example.com') === 'complaint', 'a spam complaint after delivery: shows it, suppresses (reason: complaint)')
const R3 = await A((tx) => submitReport(tx, report({ email: 'bounce.me@example.com', acknowledged: true })))
check((await outbox(R3.reference)).status === 'suppressed', 'the next report from that address gets no email (status suppressed)')

console.log('\nOther environments and bad input')
const count = async () => (await ownerQuery('select count(*)::int as n from public.email_webhook_events'))[0].n
const n0 = await count()
check(await ev('msg_x', 'msg-from-production', 'email.delivered') === 'unknown' && await count() === n0, 'an email this database never sent: ignored, nothing stored')
for (const [args, why] of [[['bad id!', 'msg-two', 'email.delivered'], 'a bad delivery id'], [['msg_ok', 'msg two', 'email.delivered'], 'a bad email id'],
  [['msg_ok', 'msg-two', 'DROP TABLE'], 'a bad event name'], [[null, 'msg-two', 'email.delivered'], 'a missing delivery id']])
  check(await errOf(() => ev(...args)) === '22023', `${why} is refused`)

console.log('\nWho sees it')
const log = await S(MGR, (tx) => loadEmailLog(tx))
const mine = log.find((e) => e.reference === R1.reference)
check(mine && mine.delivery_status === 'bounced' && shownStatus(mine) === 'bounced', 'the manager sees Bounced in Settings → Customer emails')
check(!(await S(OTHER, (tx) => loadEmailLog(tx))).some((e) => e.reference === R1.reference), 'another hotel’s manager does not')
check(await errOf(() => A((tx) => tx.query('select * from public.email_webhook_events'))) === '42501', 'guests cannot read the event table')
check(await errOf(() => S(MGR, (tx) => tx.query('select * from public.email_webhook_events'))) === '42501', 'nor can staff')
check(await errOf(() => S(MGR, (tx) => tx.query(`select public.record_email_event('msg_s', 'msg-two', 'email.delivered', null)`))) === '42501',
  'staff cannot fake delivery events')

console.log('\nIt goes with the email')
await owner(`delete from public.email_outbox where id = ${e1.id}`)
check((await ownerQuery(`select count(*)::int as n from public.email_webhook_events where outbox_id = ${e1.id}`))[0].n === 0, 'deleting the email deletes its events')

if (real) await pool.end()
else await db.exec('reset role')
await close()
console.log(failures ? `\n${failures} FAILED` : '\nall delivery event checks passed')
process.exit(failures ? 1 : 0)
