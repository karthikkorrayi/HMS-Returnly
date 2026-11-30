// Run with: npm run test:db
// PR S: the guest acknowledgement and the tracking timeline (migration 026),
// run as the app runs them: guests submit and look up through the public
// functions, staff act through the data layer with row-level security.
// Checks: the acknowledgement is stored with the report in the same
// transaction, once, only by that report's own token, within 10 minutes;
// the guest view's timeline holds only status changes and times (no notes,
// names or ids); the page's progress is built from it. Both test databases.
import { openTestDb } from './test-db.mjs'
import { createDb } from '../../src/lib/db/core.ts'
import { returnlyTypes } from '../../src/lib/db/pg-types.ts'
import { submitReport } from '../../src/lib/requests/public-queries.ts'
import { reportStatus } from '../../src/lib/requests/public-queries.ts'
import { ACK_VERSION } from '../../src/lib/requests/email.ts'
import { trackingProgress } from '../../src/lib/requests/timeline.ts'
import { readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '')
const MIGRATION = '20261128000026_guest_ack_timeline.sql'
const { db, kind, urlFor, close } = await openTestDb('guest_ack_timeline')
console.log('database: ' + kind)
const real = kind !== 'PGlite'
let failures = 0
const pass = (m) => console.log('  ok   ' + m)
const fail = (m) => { failures++; console.log('  FAIL ' + m) }
const check = (cond, msg, detail = '') => (cond ? pass(msg) : fail(msg + (detail ? ' → ' + detail : '')))
const asOwner = (sql) => db.exec(`set role app_owner;\n${sql}\n;reset role;`)

// Every migration before 024 first, so the copy of existing reports can be checked.
await db.exec(readFileSync(`${ROOT}/db/bootstrap/000_platform.sql`, 'utf8'))
const files = readdirSync(`${ROOT}/db/migrations`).sort()
check(files.includes(MIGRATION), 'migration 026 is present')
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
const found = (email, o = {}) => report({ reportType: 'found', email, itemName: 'Umbrella', customerName: null, bookingRef: null, whereabouts: 'handed_in', ...o })


console.log('\nThe acknowledgement is recorded with the report, in the same transaction')
const ack = async (ref) => (await ownerQuery(`select guest_acknowledged_at as at, guest_acknowledgement_version as v from public.customer_requests where reference = '${ref}'`))[0]
const R1 = await A((tx) => submitReport(tx, report({ email: 'ack1@example.com', acknowledged: true })))
let a1 = await ack(R1.reference)
check(a1.at && a1.v === ACK_VERSION, 'ticked: time and wording version stored', JSON.stringify(a1))
const R2 = await A((tx) => submitReport(tx, found('ack2@example.com')))
check((await ack(R2.reference)).at === null, 'without the flag nothing is recorded (the server action refuses such a submission)')
check(await errOf(() => A((tx) => tx.rpc('record_guest_acknowledgement', { p_reference: R1.reference, p_token: R1.token, p_version: ACK_VERSION }))) === 'P0001',
  'it can only be recorded once')
check(await errOf(() => A((tx) => tx.rpc('record_guest_acknowledgement', { p_reference: R2.reference, p_token: R1.token, p_version: ACK_VERSION }))) === 'P0001',
  'another report’s token can’t record it')
check(await errOf(() => A((tx) => tx.rpc('record_guest_acknowledgement', { p_reference: R2.reference, p_token: R2.token, p_version: 'Bad Version!' }))) === '22023',
  'an unknown wording label is refused')
await owner(`update public.customer_requests set created_at = now() - interval '11 minutes' where reference = '${R2.reference}'`)
check(await errOf(() => A((tx) => tx.rpc('record_guest_acknowledgement', { p_reference: R2.reference, p_token: R2.token, p_version: ACK_VERSION }))) === 'P0001',
  'only within 10 minutes of the report')
const before = (await ownerQuery(`select count(*)::int as n from public.customer_requests`))[0].n
check(await errOf(() => A(async (tx) => {
  const r = await submitReport(tx, report({ email: 'ack3@example.com' }))
  await tx.rpc('record_guest_acknowledgement', { p_reference: r.reference, p_token: 'f'.repeat(64), p_version: ACK_VERSION })
})) === 'P0001' && (await ownerQuery(`select count(*)::int as n from public.customer_requests`))[0].n === before,
  'if recording fails, the report is not saved either (one transaction)')
check(await errOf(() => S(MGR, (tx) => tx.query(`update public.customer_requests set guest_acknowledged_at = null`))) !== '',
  'staff can’t change it')

console.log('\nThe tracking timeline: status changes and times only')
const rid = (await ownerQuery(`select id from public.customer_requests where reference = '${R1.reference}'`))[0].id
await S(MGR, (tx) => tx.rpc('set_request_status', { p_request_id: rid, p_to: 'under_investigation', p_note: 'PRIVATE staff note: checked lockers' }))
await S(MGR, (tx) => tx.rpc('message_customer', { p_request_id: rid, p_body: 'Which colour was the strap?', p_ask: true }))
await S(MGR, (tx) => tx.rpc('add_request_note', { p_request_id: rid, p_body: 'INTERNAL note only for staff' }))
const v = await A((tx) => reportStatus(tx, R1.reference, R1.token))
check(Array.isArray(v.timeline) && v.timeline.map((e) => e.status).join() === 'pending_review,under_investigation,awaiting_customer',
  'the guest view lists the real status changes, oldest first', JSON.stringify(v.timeline))
check(v.timeline.every((e) => Object.keys(e).sort().join() === 'at,status' && !Number.isNaN(Date.parse(e.at))), 'each entry is only a status and a time')
const raw = JSON.stringify(v)
check(!raw.includes('PRIVATE') && !raw.includes('INTERNAL') && !/\bMo\b/.test(raw) && !raw.includes(MGR), 'no staff notes, reasons, names or ids')
const prog = trackingProgress(v)
check(prog.current === 'Contact required' && prog.history.map((h) => h.status).join() === 'Submitted,Under review,Contact required',
  'the page shows Submitted → Under review → Contact required', JSON.stringify(prog.history))
check(prog.upcoming.map((u) => u.status).join() === 'Matched,Resolved', 'then what comes next, without dates')
const other = await A((tx) => reportStatus(tx, R2.reference, R2.token))
check(other.timeline.length === 1 && other.timeline[0].status === 'pending_review', 'each report shows only its own history')

if (real) await pool.end()
else await db.exec('reset role')
await close()
console.log(failures ? `\n${failures} FAILED` : '\nall acknowledgement and timeline checks passed')
process.exit(failures ? 1 : 0)
