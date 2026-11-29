// Resend webhooks (POST /api/webhooks/resend). Resend signs every call the
// Svix way: HMAC-SHA256 over "<svix-id>.<svix-timestamp>.<raw body>" with the
// endpoint's secret (whsec_…, base64 after the prefix); the svix-signature
// header holds one or more "v1,<base64>" values, any of which may match.
// Calls older or newer than 5 minutes are refused (replays).
// Pure (node:crypto only), so tests can use it.
import { createHmac, timingSafeEqual } from 'node:crypto'

export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60
export const WEBHOOK_MAX_BYTES = 256 * 1024

export type WebhookHeaders = { id: string | null; timestamp: string | null; signature: string | null }

/** True only when one of the signatures matches and the call is recent. */
export function verifyResendWebhook(rawBody: string, h: WebhookHeaders, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!secret.startsWith('whsec_') || !h.id || !h.timestamp || !h.signature) return false
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(h.id) || !/^\d{1,12}$/.test(h.timestamp)) return false
  if (Math.abs(nowSeconds - Number(h.timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return false
  let key: Buffer
  try { key = Buffer.from(secret.slice('whsec_'.length), 'base64') } catch { return false }
  if (key.length < 16) return false
  const expected = createHmac('sha256', key).update(`${h.id}.${h.timestamp}.${rawBody}`).digest()
  for (const part of h.signature.split(' ')) {
    const [version, value] = part.split(',', 2)
    if (version !== 'v1' || !value) continue
    let given: Buffer
    try { given = Buffer.from(value, 'base64') } catch { continue }
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true
  }
  return false
}

export type ResendEvent = { type: string; emailId: string; detail: string | null }

/** The parts we use from a (verified) event; null when it isn't an email event. */
export function parseResendEvent(rawBody: string): ResendEvent | null {
  let body: unknown
  try { body = JSON.parse(rawBody) } catch { return null }
  const b = body as { type?: unknown; data?: { email_id?: unknown; bounce?: { type?: unknown; subType?: unknown }; failed?: { reason?: unknown } } }
  if (typeof b?.type !== 'string' || !/^email\.[a-z_]{1,40}$/.test(b.type)) return null
  const emailId = b.data?.email_id
  if (typeof emailId !== 'string' || !/^[A-Za-z0-9-]{1,200}$/.test(emailId)) return null
  // A short code only (e.g. "Permanent/General"); never addresses or message text.
  const parts = [b.data?.bounce?.type, b.data?.bounce?.subType].filter((x): x is string => typeof x === 'string')
  const raw = parts.length ? parts.join('/') : typeof b.data?.failed?.reason === 'string' ? b.data.failed.reason : ''
  const detail = raw.replace(/[^A-Za-z0-9 _./:-]/g, '').slice(0, 80) || null
  return { type: b.type, emailId, detail }
}
