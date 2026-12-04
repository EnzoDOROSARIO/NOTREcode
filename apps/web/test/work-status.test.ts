import { assert, describe, it } from '@effect/vitest'
import { workStatuses, workStatusGlyph, workStatusInk, workStatusOf, workStatusWords, type WorkFacts, type WorkStatus } from '../src/web/ui/work-status.ts'

/**
 * One status vocabulary for the header and the list (plans, WW5). Before this module they disagreed about the same fact:
 * the panel's header said `Needs approval` for a run parked on an approval (`thread-panel.ts` `runStateWords`) while the
 * sidebar row said `waiting` with the accessible name "Waiting for you" (`plugins/threads/src/ui/thread-list.ts` `stateChip`), and a
 * finished run showed nothing at all. The lookup below is presentation only: it reads the typed run facts the two
 * surfaces already hold (`RunState` from `runs`, the list's reduction of `agent.events`, a turn's `stopReason`) and says
 * which glyph, ink and word they wear. It never decides whether a turn failed, and it never folds in health, unread
 * counts or selection: those are independent inputs the kit renderers keep.
 */

/** One fixture row: the facts a surface can hold, the status they must produce, and the sentence that says why. */
interface Row {
  readonly facts: WorkFacts
  readonly status: WorkStatus | null
  readonly why: string
}

const rows: ReadonlyArray<Row> = [
  // Work in progress: the run the header watches, and the turn the list reduces from `agent.events`.
  { facts: { state: 'queued' }, status: 'working', why: 'a queued run has started' },
  { facts: { state: 'running' }, status: 'working', why: 'a running turn is working' },
  { facts: { turn: 'running' }, status: 'working', why: 'the list sees progress steps' },
  // The person's decision outranks the run's own liveness: an approval is never drawn as work in progress.
  { facts: { state: 'waitingApproval' }, status: 'needs-you', why: 'a parked approval needs a person' },
  { facts: { turn: 'waiting' }, status: 'needs-you', why: 'the list saw ApprovalNeeded' },
  { facts: { state: 'running', turn: 'waiting' }, status: 'needs-you', why: 'a run that still reads running while it waits on an approval' },
  // A failure is a failure whether or not the person came back to it: it survives a read.
  { facts: { state: 'failed' }, status: 'failed', why: 'a failed run' },
  { facts: { state: 'failed', seen: false }, status: 'failed', why: 'a failed run nobody has opened' },
  { facts: { state: 'failed', seen: true }, status: 'failed', why: 'a failure does not become Done after a read' },
  // A result is Ready only while it is unseen, and only when the surface knows that much.
  { facts: { state: 'completed', seen: false }, status: 'ready', why: 'a finished run with an unseen result' },
  { facts: { state: 'completed', seen: true }, status: 'done', why: 'a finished run the person has read' },
  { facts: { state: 'completed' }, status: 'done', why: 'an unobserved read state never claims Ready' },
  // A turn that did not finish its work is stopped, never Ready, even with an unseen result.
  { facts: { state: 'cancelled' }, status: 'stopped', why: 'a cancelled run did not finish its work' },
  { facts: { state: 'cancelled', seen: false }, status: 'stopped', why: 'a skipped run is never Ready' },
  { facts: { stopReason: 'interrupted', seen: false }, status: 'stopped', why: 'an interrupted turn is never Ready' },
  { facts: { stopReason: 'rejected', seen: false }, status: 'stopped', why: 'a rejected turn is never Ready' },
  { facts: { stopReason: 'max-steps', seen: false }, status: 'stopped', why: 'a turn out of steps is never Ready' },
  // A turn that did finish says the same thing as a completed run.
  { facts: { stopReason: 'stop', seen: false }, status: 'ready', why: 'a finished turn with an unseen result' },
  { facts: { stopReason: 'stop', seen: true }, status: 'done', why: 'a finished turn the person has read' },
  // Parked without a human decision stays neutral, and says which kind of wait it is.
  { facts: { state: 'waiting' }, status: 'waiting', why: 'a durable wait on a timer, an event or a child' },
  { facts: { state: 'paused' }, status: 'paused', why: 'a paused run nobody is asked about' },
  // Nothing observed is nothing drawn: never a stale Idle, never a guessed glyph.
  { facts: {}, status: null, why: 'no run and no turn observed' },
  { facts: { seen: false }, status: null, why: 'an unseen result without a run says nothing about work' },
  { facts: { seen: true }, status: null, why: 'a read without a run says nothing about work' },
]

describe('workStatusOf', () => {
  for (const row of rows) {
    it(`${row.why}: ${JSON.stringify(row.facts)} → ${String(row.status)}`, () => {
      assert.strictEqual(workStatusOf(row.facts), row.status)
    })
  }

  it('draws nothing for a thread nobody has facts about, and has no Idle to fall back to', () => {
    assert.strictEqual(workStatusOf({}), null)
    assert.notInclude<string>(workStatuses, 'idle')
  })
})

describe('the kit renderer pieces', () => {
  it('gives every status a glyph, an ink and a word', () => {
    for (const status of workStatuses) {
      assert.isString(workStatusGlyph[status])
      assert.isAbove(workStatusGlyph[status].length, 0)
      assert.isString(workStatusInk[status])
      assert.isAbove(workStatusInk[status].length, 0)
      assert.match(workStatusWords[status], /^[A-Z][a-z]+( [a-z]+)?$/)
    }
  })

  it('keeps each status visually distinct, so one row cannot wear another status glyph', () => {
    assert.lengthOf(new Set(workStatuses.map(status => workStatusGlyph[status])), workStatuses.length)
    assert.lengthOf(new Set(workStatuses.map(status => workStatusWords[status])), workStatuses.length)
  })

  it('names the two facts the old surfaces disagreed about, and the four outcomes', () => {
    // The words the header and the row must both read now (the module's `workStatusWords`, not a renderer's own table).
    assert.strictEqual(workStatusWords['needs-you'], 'Needs you')
    assert.strictEqual(workStatusWords['failed'], 'Failed')
    assert.strictEqual(workStatusWords['ready'], 'Ready')
    assert.strictEqual(workStatusWords['done'], 'Done')
    assert.strictEqual(workStatusWords['working'], 'Working')
    assert.strictEqual(workStatusWords['waiting'], 'Waiting')
  })
})
