'use client'
import { HEADLINE, trackingProgress } from '@/lib/requests/timeline'
import { customerStatus, type CustomerStatusView } from '@/lib/requests/types'

// The guest's progress: a step bar at the top and an animated vertical
// timeline of what really happened (status changes with their times), then
// what comes next (no dates, no estimates). Built from the guest view only:
// no staff names, notes or other guests' data. Motion is reduced for guests
// who ask their device for less motion (styles in foundora.css).
const when = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }).format(new Date(iso))

export default function TrackingTimeline({ view }: { view: CustomerStatusView }) {
  const p = trackingProgress(view)
  const status = customerStatus(view.status, view.report_type ?? 'lost')
  const pct = Math.round((Math.min(p.reached, p.steps.length) / p.steps.length) * 100)
  const tone = p.current === 'Closed' ? 'closed' : p.finished ? 'done' : p.current === 'Contact required' ? 'attention' : 'active'

  return (
    <div className={`track-progress track-${tone}`}>
      <div className="track-head">
        <p className="track-ref-label">Your reference</p>
        <p className="track-ref">{view.reference}</p>
        <p className="hint">{view.hotel_name ? `${view.hotel_name} · ` : ''}{view.report_type === 'found' ? 'Found item' : 'Lost item'} · {view.item_name}</p>
      </div>

      <div className="track-now" key={view.status}>
        <span className="track-badge">{p.current}</span>
        <h2 id="trk-status" className="mt-2 text-2xl font-bold">{view.report_type === 'found' && p.current === 'Matched' ? 'The hotel has what it needs' : HEADLINE[p.current]}</h2>
        <p className="mt-1 max-w-prose">{status.body}</p>
      </div>

      <div className="track-bar" role="progressbar" aria-label="Report progress" aria-valuemin={0} aria-valuemax={p.steps.length} aria-valuenow={Math.min(p.reached, p.steps.length)}
        aria-valuetext={`${p.current}: step ${Math.min(p.reached, p.steps.length)} of ${p.steps.length}`}>
        <div className="track-bar-fill" style={{ width: `${pct}%` }} />
      </div>
      <ol className="track-steps" aria-hidden="true">
        {p.steps.map((s, i) => (
          <li key={s} className={i < p.reached - 1 || p.finished ? 'is-done' : i === p.reached - 1 ? 'is-current' : ''}>{s}</li>
        ))}
      </ol>

      <h3 className="mt-6 font-bold">Progress</h3>
      <ol className="track-timeline">
        {p.history.map((e, i) => {
          const isLast = i === p.history.length - 1
          const state = isLast && !p.finished ? 'current' : 'done'
          return (
            <li key={`${e.status}-${i}`} className={`track-item is-${state}`} style={{ animationDelay: `${i * 90}ms` }}>
              <span className="track-dot" aria-hidden="true" />
              <div>
                <p className="font-semibold">{e.status}{state === 'current' && <span className="sr-only"> (current)</span>}</p>
                <p className="text-sm">{e.text}</p>
                {e.at && <p className="hint"><time dateTime={e.at}>{when(e.at)}</time></p>}
              </div>
            </li>
          )
        })}
        {p.upcoming.map((u, i) => (
          <li key={u.status} className="track-item is-upcoming" style={{ animationDelay: `${(p.history.length + i) * 90}ms` }}>
            <span className="track-dot" aria-hidden="true" />
            <div>
              <p className="font-semibold">{u.status} <span className="hint font-normal">· next</span></p>
              <p className="hint">{u.text}</p>
            </div>
          </li>
        ))}
      </ol>
      {p.finished && <p className="track-final">{p.current === 'Resolved' ? 'This report is complete.' : 'This report is closed.'} Thank you for using the hotel’s lost &amp; found.</p>}
    </div>
  )
}
