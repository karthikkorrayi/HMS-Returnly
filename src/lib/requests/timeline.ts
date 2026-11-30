// The guest tracking page's progress (src/components/enquiry/TrackingTimeline.tsx),
// built only from what the report really went through: the status changes in
// the guest view (migration 026, "timeline") with their times. Nothing is
// estimated: stages not reached yet are shown as "next", without dates.
// Pure (no React), so tests can use it.
import { GUEST_STATUS, type CustomerStatusView, type GuestStatus, type RequestStatus } from './types'

export type TimelineEntry = { status: GuestStatus; at: string; text: string }
export type UpcomingStage = { status: GuestStatus; text: string }
export type Progress = {
  current: GuestStatus
  finished: boolean
  /** Steps on the progress bar, and how many are complete (the current one counts). */
  steps: GuestStatus[]
  reached: number
  history: TimelineEntry[]
  upcoming: UpcomingStage[]
}

const DONE_TEXT: Record<'lost' | 'found', Record<GuestStatus, string>> = {
  lost: {
    Submitted: 'Your report reached the hotel.',
    'Under review': 'The hotel team is checking the items it holds.',
    'Contact required': 'The hotel asked you for more information.',
    Matched: 'The hotel believes it has your item.',
    Resolved: 'Your report was resolved.',
    Closed: 'Your report was closed.',
  },
  found: {
    Submitted: 'Your report reached the hotel.',
    'Under review': 'The hotel team is looking into your report.',
    'Contact required': 'The hotel asked you for more information.',
    Matched: 'The hotel has the details it needs.',
    Resolved: 'Your report was resolved.',
    Closed: 'Your report was closed.',
  },
}

const NEXT_TEXT: Record<'lost' | 'found', Partial<Record<GuestStatus, string>>> = {
  lost: {
    'Under review': 'The hotel team checks your description against the items it holds.',
    Matched: 'If the hotel finds an item that matches, it will tell you here and by email.',
    Resolved: 'The report is completed, for example once the item is back with you.',
  },
  found: {
    'Under review': 'The hotel team looks into your report.',
    Resolved: 'The report is completed once the hotel has dealt with the item.',
  },
}

/** The headline over the current status (the guest wording stays in the badge). */
export const HEADLINE: Record<GuestStatus, string> = {
  Submitted: 'Your report has been received',
  'Under review': 'The hotel team is reviewing your report',
  'Contact required': 'The hotel needs your reply',
  Matched: 'The hotel believes it has your item',
  Resolved: 'Your report is resolved',
  Closed: 'Your report is closed',
}

const PATH: Record<'lost' | 'found', GuestStatus[]> = {
  lost: ['Submitted', 'Under review', 'Matched', 'Resolved'],
  found: ['Submitted', 'Under review', 'Resolved'],
}

/** Where a guest status sits on the progress bar (Contact required counts as Under review). */
function stepOf(path: GuestStatus[], s: GuestStatus): number {
  if (s === 'Contact required') return path.indexOf('Under review')
  if (s === 'Closed') return path.length - 1
  return path.indexOf(s)
}

export function trackingProgress(view: Pick<CustomerStatusView, 'status' | 'report_type' | 'created_at' | 'timeline'>): Progress {
  const type = view.report_type === 'found' ? 'found' : 'lost'
  const current = GUEST_STATUS[view.status]
  const finished = current === 'Resolved' || current === 'Closed'

  // Real history: each change to a different guest status, oldest first.
  const history: TimelineEntry[] = []
  for (const e of view.timeline ?? []) {
    const s = GUEST_STATUS[e.status as RequestStatus]
    if (!s || history.at(-1)?.status === s) continue
    history.push({ status: s, at: e.at, text: DONE_TEXT[type][s] })
  }
  if (!history.length || history[0].status !== 'Submitted') {
    history.unshift({ status: 'Submitted', at: view.created_at, text: DONE_TEXT[type].Submitted })
  }
  // The report's status is the authority; a history that ends elsewhere is completed by it.
  if (history.at(-1)!.status !== current) history.push({ status: current, at: '', text: DONE_TEXT[type][current] })

  const path = PATH[type]
  const steps = current === 'Closed' ? [...path.slice(0, -1), 'Closed' as GuestStatus] : path
  const at = stepOf(steps, current)
  const reached = finished ? steps.length : Math.max(at, 0) + 1
  const upcoming = finished ? [] : steps.slice(at + 1)
    .filter((s) => NEXT_TEXT[type][s])
    .map((s) => ({ status: s, text: NEXT_TEXT[type][s]! }))
  return { current, finished, steps, reached, history, upcoming }
}
