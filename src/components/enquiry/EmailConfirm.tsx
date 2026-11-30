'use client'
import { useId, useState } from 'react'
import { ACK_NOTE, ACK_TEXT } from '@/lib/requests/email'

// "Is this your correct email address?" — shown before a report is sent, with
// the acknowledgement in the same step (one tick, no extra screen). The
// report is only sent after the box is ticked and "Yes, send" is pressed;
// "Change it" goes back to the field. This in-app confirmation replaces email
// verification (by decision). The acknowledgement is recorded with the report
// (migration 026): it tells the guest how the address is used; it is not
// marketing consent.
export default function EmailConfirm({
  email,
  question,
  hint,
  busy,
  onYes,
  onChange,
}: {
  email: string
  question: string
  hint: string | null
  busy: boolean
  onYes: () => void
  onChange: () => void
}) {
  const uid = useId()
  const [ack, setAck] = useState(false)
  const [nudge, setNudge] = useState(false)
  return (
    <div role="alertdialog" aria-labelledby={`${uid}-question`} aria-describedby={`${uid}-address ${uid}-note`}
      className="rounded-xl border border-teal bg-teal-soft p-4">
      <p id={`${uid}-question`} className="font-semibold">{question}</p>
      <p id={`${uid}-address`} className="mt-2 break-all text-lg font-bold">{email}</p>
      {hint && <p className="mt-1 text-sm text-attention">{hint}</p>}
      <label htmlFor={`${uid}-ack`} className="mt-3 flex cursor-pointer items-start gap-3 rounded-lg bg-surface p-3 text-sm leading-relaxed">
        <input id={`${uid}-ack`} type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-teal" checked={ack}
          onChange={(e) => { setAck(e.target.checked); setNudge(false) }} aria-describedby={nudge ? `${uid}-nudge` : undefined} />
        <span>{ACK_TEXT}</span>
      </label>
      <p id={`${uid}-note`} className="hint mt-2">{ACK_NOTE}</p>
      {nudge && <p id={`${uid}-nudge`} role="alert" className="mt-1 text-sm text-danger">Please tick the box above to send your report.</p>}
      <div className="mt-3 flex flex-wrap gap-3">
        <button type="button" className={`btn btn-primary ${ack ? '' : 'opacity-60'}`} disabled={busy} aria-disabled={!ack}
          onClick={() => (ack ? onYes() : setNudge(true))}>
          {busy ? 'Sending…' : 'Yes, send'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onChange} disabled={busy}>
          No, change it
        </button>
      </div>
    </div>
  )
}
