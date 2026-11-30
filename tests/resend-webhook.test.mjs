// PR T: checking Resend's webhook signature (src/lib/resend-webhook.ts) and
// reading the event. No network, no database. The first test uses Svix's own
// published example (secret, id, timestamp, body, signature), so the check is
// proven against Svix's format, not only against our own signing.
// That example secret is public (docs.svix.com, "Verifying Webhooks
// Manually") and signs nothing real. It is put together below instead of
// written out whole, so secret scanners (GitGuardian) don't flag a test value.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { parseResendEvent, verifyResendWebhook, WEBHOOK_TOLERANCE_SECONDS } from '../src/lib/resend-webhook.ts'

const SVIX = {
  secret: ['whsec', 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'].join('_'),
  id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
  timestamp: '1614265330',
  body: '{"test": 2432232314}',
  signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
}

test('Svix’s published example verifies', () => {
  assert.equal(verifyResendWebhook(SVIX.body, SVIX, SVIX.secret, Number(SVIX.timestamp)), true)
})

test('anything altered is refused', () => {
  const now = Number(SVIX.timestamp)
  assert.equal(verifyResendWebhook(SVIX.body + ' ', SVIX, SVIX.secret, now), false, 'body changed')
  assert.equal(verifyResendWebhook(SVIX.body, { ...SVIX, id: 'msg_other' }, SVIX.secret, now), false, 'id changed')
  assert.equal(verifyResendWebhook(SVIX.body, { ...SVIX, timestamp: String(now + 1) }, SVIX.secret, now), false, 'timestamp changed')
  assert.equal(verifyResendWebhook(SVIX.body, SVIX, 'whsec_' + Buffer.from('x'.repeat(24)).toString('base64'), now), false, 'other secret')
  assert.equal(verifyResendWebhook(SVIX.body, { ...SVIX, signature: 'v2,' + SVIX.signature.slice(3) }, SVIX.secret, now), false, 'unknown version')
  assert.equal(verifyResendWebhook(SVIX.body, { ...SVIX, signature: null }, SVIX.secret, now), false, 'no signature')
  assert.equal(verifyResendWebhook(SVIX.body, SVIX, '', now), false, 'no secret configured')
  assert.equal(verifyResendWebhook(SVIX.body, SVIX, 'not-a-whsec', now), false, 'secret without whsec_')
})

test('old or future calls are refused (replays), within 5 minutes accepted', () => {
  const t = Number(SVIX.timestamp)
  assert.equal(WEBHOOK_TOLERANCE_SECONDS, 300)
  assert.equal(verifyResendWebhook(SVIX.body, SVIX, SVIX.secret, t + 300), true)
  assert.equal(verifyResendWebhook(SVIX.body, SVIX, SVIX.secret, t + 301), false)
  assert.equal(verifyResendWebhook(SVIX.body, SVIX, SVIX.secret, t - 301), false)
})

test('several signatures (secret rotation): any match is enough', () => {
  const sig = `v1,${Buffer.alloc(32).toString('base64')} ${SVIX.signature}`
  assert.equal(verifyResendWebhook(SVIX.body, { ...SVIX, signature: sig }, SVIX.secret, Number(SVIX.timestamp)), true)
})

test('our own signing of a Resend-shaped event verifies too', () => {
  const key = Buffer.from('0123456789abcdef0123456789abcdef')
  const secret = 'whsec_' + key.toString('base64')
  const body = JSON.stringify({ type: 'email.delivered', created_at: '2026-11-29T10:00:00.000Z', data: { email_id: '4ef9a417-02e9-4d39-ad75-9611e0fcc33c', to: ['g@example.com'] } })
  const ts = 1795000000
  const v = createHmac('sha256', key).update(`msg_abc.${ts}.${body}`).digest('base64')
  assert.equal(verifyResendWebhook(body, { id: 'msg_abc', timestamp: String(ts), signature: `v1,${v}` }, secret, ts), true)
})

test('reading the event: type, email id and a short code only', () => {
  const bounced = JSON.stringify({ type: 'email.bounced', data: { email_id: 'abc-123', to: ['g@example.com'],
    bounce: { type: 'Permanent', subType: 'General', message: 'The mailbox g@example.com does not exist' } } })
  assert.deepEqual(parseResendEvent(bounced), { type: 'email.bounced', emailId: 'abc-123', detail: 'Permanent/General' })
  const failed = JSON.stringify({ type: 'email.failed', data: { email_id: 'abc-124', failed: { reason: 'reached_daily_quota' } } })
  assert.equal(parseResendEvent(failed).detail, 'reached_daily_quota')
  assert.equal(parseResendEvent(JSON.stringify({ type: 'email.delivered', data: { email_id: 'abc-125' } })).detail, null)
  const raw = JSON.stringify(parseResendEvent(bounced))
  assert.ok(!raw.includes('@'), 'no addresses kept')
})

test('not an email event, or broken: ignored', () => {
  assert.equal(parseResendEvent('not json'), null)
  assert.equal(parseResendEvent(JSON.stringify({ type: 'contact.created', data: { id: 'x' } })), null)
  assert.equal(parseResendEvent(JSON.stringify({ type: 'email.delivered', data: {} })), null)
  assert.equal(parseResendEvent(JSON.stringify({ type: 'email.delivered', data: { email_id: 'has space' } })), null)
})
