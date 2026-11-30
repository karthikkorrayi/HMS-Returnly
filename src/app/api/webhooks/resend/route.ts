// POST /api/webhooks/resend — Resend tells us what happened to an email after
// it accepted it (delivered, delayed, bounced, marked as spam, failed).
//
//   1. the signature is checked first (RESEND_WEBHOOK_SECRET, whsec_…, from
//      Resend → Webhooks); anything unsigned, altered or older than 5 minutes
//      gets 401 and changes nothing;
//   2. record_email_event() (migration 027) stores it once per delivery id and
//      never lets a status step back; bounced/complained addresses are
//      suppressed for future emails.
// Answers 200 for anything handled (including repeats and emails from another
// environment), so Resend stops retrying; 500 only when our database fails,
// so Resend retries later. Logs carry no addresses or email content.
import { connection } from 'next/server'
import { withAnon } from '@/lib/db'
import { parseResendEvent, verifyResendWebhook, WEBHOOK_MAX_BYTES } from '@/lib/resend-webhook'

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

export async function POST(request: Request) {
  await connection()
  const secret = (process.env.RESEND_WEBHOOK_SECRET ?? '').trim()
  if (!secret) {
    console.error('resend webhook: RESEND_WEBHOOK_SECRET is not set on this service')
    return json({ error: 'not configured' }, 500)
  }
  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > WEBHOOK_MAX_BYTES) return json({ error: 'too large' }, 413)
  const raw = await request.text()
  if (raw.length > WEBHOOK_MAX_BYTES) return json({ error: 'too large' }, 413)

  const ok = verifyResendWebhook(raw, {
    id: request.headers.get('svix-id'),
    timestamp: request.headers.get('svix-timestamp'),
    signature: request.headers.get('svix-signature'),
  }, secret)
  if (!ok) return json({ error: 'invalid signature' }, 401)

  const event = parseResendEvent(raw)
  if (!event) return json({ result: 'ignored' }, 200) // signed, but not an email event we use

  try {
    const result = await withAnon(async (tx) => {
      const { rows } = await tx.query<{ r: string }>('select public.record_email_event($1, $2, $3, $4) as r',
        [request.headers.get('svix-id'), event.emailId, event.type, event.detail])
      return rows[0]?.r ?? 'unknown'
    })
    return json({ result }, 200)
  } catch (e) {
    console.error('resend webhook: could not record the event', (e as { code?: string })?.code ?? 'error')
    return json({ error: 'try again' }, 500)
  }
}

export function GET() {
  return json({ error: 'POST only' }, 405)
}
