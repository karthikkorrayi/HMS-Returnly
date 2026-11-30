// PR S: the guest tracking page's progress (src/lib/requests/timeline.ts) is
// built only from real status changes; stages not reached are "next" without
// dates; the guest wording is used; nothing is invented.
import test from 'node:test'
import assert from 'node:assert/strict'
import { trackingProgress } from '../src/lib/requests/timeline.ts'
import { ACK_TEXT, ACK_VERSION } from '../src/lib/requests/email.ts'

const T0 = '2026-11-28T10:00:00Z', T1 = '2026-11-28T11:00:00Z', T2 = '2026-11-28T12:00:00Z', T3 = '2026-11-29T09:00:00Z'
const view = (status, timeline, report_type = 'lost') => ({ status, report_type, created_at: T0, timeline })

test('just submitted: one real entry, the rest are "next" without dates', () => {
  const p = trackingProgress(view('pending_review', [{ status: 'pending_review', at: T0 }]))
  assert.deepEqual(p.history.map((h) => [h.status, h.at]), [['Submitted', T0]])
  assert.deepEqual(p.upcoming.map((u) => u.status), ['Under review', 'Matched', 'Resolved'])
  assert.ok(p.upcoming.every((u) => !('at' in u)), 'no dates for what has not happened')
  assert.equal(p.reached, 1); assert.equal(p.finished, false)
})

test('real history in order; internal statuses that look the same to guests are merged', () => {
  const p = trackingProgress(view('awaiting_admin', [
    { status: 'pending_review', at: T0 }, { status: 'under_investigation', at: T1 }, { status: 'awaiting_admin', at: T2 }]))
  assert.deepEqual(p.history.map((h) => h.status), ['Submitted', 'Under review'])
  assert.equal(p.history[1].at, T1, 'the time it first went under review')
  assert.equal(p.current, 'Under review')
})

test('a question and the answer both show, with their times', () => {
  const p = trackingProgress(view('under_investigation', [
    { status: 'pending_review', at: T0 }, { status: 'under_investigation', at: T1 },
    { status: 'awaiting_customer', at: T2 }, { status: 'under_investigation', at: T3 }]))
  assert.deepEqual(p.history.map((h) => [h.status, h.at]), [['Submitted', T0], ['Under review', T1], ['Contact required', T2], ['Under review', T3]])
  assert.deepEqual(p.upcoming.map((u) => u.status), ['Matched', 'Resolved'])
})

test('resolved and closed are final: no "next" steps, the bar is full', () => {
  const r = trackingProgress(view('resolved', [{ status: 'pending_review', at: T0 }, { status: 'approved', at: T1 }, { status: 'resolved', at: T2 }]))
  assert.equal(r.finished, true); assert.equal(r.upcoming.length, 0); assert.equal(r.reached, r.steps.length)
  assert.deepEqual(r.history.map((h) => h.status), ['Submitted', 'Matched', 'Resolved'])
  const c = trackingProgress(view('rejected', [{ status: 'pending_review', at: T0 }, { status: 'rejected', at: T1 }]))
  assert.equal(c.current, 'Closed'); assert.equal(c.steps.at(-1), 'Closed'); assert.equal(c.upcoming.length, 0)
})

test('found reports never mention matching', () => {
  const p = trackingProgress(view('pending_review', [{ status: 'pending_review', at: T0 }], 'found'))
  assert.deepEqual(p.steps, ['Submitted', 'Under review', 'Resolved'])
  assert.ok(!JSON.stringify(p).includes('Matched'))
})

test('older reports without a timeline still show the submission time', () => {
  const p = trackingProgress(view('under_investigation', undefined))
  assert.deepEqual(p.history.map((h) => [h.status, h.at]), [['Submitted', T0], ['Under review', '']])
})

test('the acknowledgement wording and its version label', () => {
  assert.match(ACK_TEXT, /^I acknowledge that the information I have provided is accurate/)
  assert.match(ACK_TEXT, /reference number, tracking information and relevant status updates/)
  assert.match(ACK_VERSION, /^[a-z0-9.-]{1,40}$/)
})
