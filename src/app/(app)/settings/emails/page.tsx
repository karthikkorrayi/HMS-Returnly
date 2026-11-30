import RecordFilters from '@/components/workspace/RecordFilters'
import Link from 'next/link'
import { requireSession } from '@/lib/auth'
import { staffPath } from '@/lib/staff-paths'
import { withStaff } from '@/lib/db'
import { EMAIL_TEMPLATE_LABEL, SHOWN_STATUS_LABEL, loadEmailLog, loadSenderHeartbeat, maskEmail, senderStatus, shownStatus } from '@/lib/email-log'
import { formatDateTime } from '@/lib/format'

// Managers: what was emailed to customers, and whether it went. The copy shown
// is exactly what the customer received, with the private link blanked out.
export default async function EmailsPage() {
  const { staff, property } = await requireSession(['manager'])
  const { rows, sender } = await withStaff(staff.user_id, async (tx) => ({ rows: await loadEmailLog(tx, 50), sender: senderStatus(await loadSenderHeartbeat(tx)) }))
  const tone = (s: string) =>
    s === 'delivered' ? 'bg-done-soft text-done'
      : ['failed', 'bounced', 'complained'].includes(s) ? 'bg-danger-soft text-danger'
      : ['retry', 'queued', 'sending', 'delayed'].includes(s) ? 'bg-attention-soft text-attention'
      : s === 'accepted' ? 'bg-teal-soft text-teal' : 'bg-paper text-muted'

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <Link href={staffPath(property.slug, '/settings')} className="text-sm font-semibold text-teal">← Settings</Link>
      <div>
        <h1 className="text-2xl font-bold">Customer emails</h1>
        <p className="hint mt-1">The last 50 emails to customers about this hotel’s reports. Sent from Foundora’s address with your hotel’s name. Private links are hidden here. “Accepted by Resend” means it was handed over; “Delivered” means the guest’s mail server received it.</p>
      </div>
      <p role={sender.state === 'ok' ? 'status' : 'alert'}
        className={`rounded-lg px-3 py-2 text-sm ${sender.state === 'ok' ? 'bg-done-soft text-done' : 'bg-attention-soft text-attention'}`}>
        {sender.text}
      </p>
      {rows.length === 0 ? (
        <p className="panel p-5 text-muted">No customer emails yet. They are created when a customer sends a report with their email address.</p>
      ) : (
        <RecordFilters scope="latest 50 customer emails" records={rows.map((e) => ({id:String(e.id),search:`${e.reference} ${maskEmail(e.recipient)} ${e.subject??''}`,status:shownStatus(e),kind:e.template,date:e.sent_at??e.created_at}))} statusLabels={SHOWN_STATUS_LABEL} kindLabels={EMAIL_TEMPLATE_LABEL}>
          {rows.map((e) => (
            <div key={e.id} className="panel p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{EMAIL_TEMPLATE_LABEL[e.template] ?? e.template}</span>
                <span className={`badge ${tone(shownStatus(e))}`}>{SHOWN_STATUS_LABEL[shownStatus(e)] ?? shownStatus(e)}</span>
              </div>
              <p className="hint mt-1">
                {e.reference} · to {maskEmail(e.recipient)} · {formatDateTime(e.sent_at ?? e.created_at)}
                {e.attempts > 1 ? ` · ${e.attempts} attempts` : ''}
                {e.last_error && e.status !== 'sent' ? ` · ${e.last_error}` : ''}
                {e.delivery_updated_at ? ` · ${shownStatus(e) === 'delivered' ? 'delivered' : 'updated'} ${formatDateTime(e.delivery_updated_at)}` : ''}
                {e.delivery_detail ? ` · ${e.delivery_detail}` : ''}
              </p>
              {e.subject && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-sm font-semibold text-teal">{e.subject}</summary>
                  <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-paper p-3 font-sans text-sm">{e.body_text}</pre>
                </details>
              )}
            </div>
          ))}
        </RecordFilters>
      )}
    </div>
  )
}
