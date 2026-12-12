import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import { allThreadEvents, type SubscriptionEntry } from '../src/contracts.ts'

/**
 * The Subscriptions panel's scenes (`plugins/thread-notify/src/ui/subscriptions.ts`, owner round 29 item 8): a thread
 * nothing listens to and that listens to nothing (one empty state, no empty boxes), the read in flight, a read that was
 * refused, and a lead thread that listens to three workers (one muted) and is heard by the overnight reviewer.
 */

/** 2026-12-05T17:00:00Z. */
const at = 1_796_490_000_000
const hour = 3_600_000

const threads = [
  { id: 'th-lead', title: 'Lead — notrecode roadmap' },
  { id: 'th-dweb', title: 'dogfood d-web: what colour is the focus ring' },
  { id: 'th-phone', title: 'dogfood d-phone: the composer on a 390 px screen' },
  { id: 'th-login', title: 'Fix the flaky login test' },
  { id: 'th-review', title: 'Overnight reviewer' },
]

/** `threads.list` answers whole threads: the panel's typed read decodes every field. */
const asThread = (thread: { readonly id: string; readonly title: string }, index: number) => ({
  id: thread.id,
  title: thread.title,
  project: '/Users/me/dev/notrecode',
  createdBy: { id: 'owner', kind: 'human' as const, installation: null },
  createdAt: at - (index + 2) * hour,
  updatedAt: at - index * 600_000,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const listed = { operation: 'threads.list', reply: { ok: true as const, output: { threads: threads.map(asThread), next: null, empty: [] } } }

const entry = (thread: string, title: string | null, over: Partial<SubscriptionEntry> = {}): SubscriptionEntry => ({
  thread,
  title,
  muted: false,
  source: 'create',
  since: at - 3 * hour,
  events: allThreadEvents,
  ...over,
})

const lead = {
  thread: 'th-lead',
  watching: [
    entry('th-dweb', 'dogfood d-web: what colour is the focus ring'),
    entry('th-phone', 'dogfood d-phone: the composer on a 390 px screen', { source: 'prompt', since: at - 40 * 60_000 }),
    entry('th-login', 'Fix the flaky login test', { muted: true, since: at - 26 * hour }),
  ],
  watchers: [entry('th-review', 'Overnight reviewer', { source: 'prompt', since: at - 5 * hour })],
}

export default defineScenes({
  plugin: 'thread-notify',
  scenes: [
    {
      id: 'thread-notify-empty',
      label: 'A thread that listens to none and that none listens to',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [listed, { operation: 'threads.subscriptions', reply: { ok: true, output: { thread: 'th-lead', watching: [], watchers: [] } } }],
    },
    { id: 'thread-notify-loading', label: 'Reading the threads', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'thread-notify-error',
      label: 'The read was refused',
      state: 'error',
      viewport: 'desktop',
      fixtures: [
        listed,
        {
          operation: 'threads.subscriptions',
          reply: { ok: false, error: 'ThreadNotifyStorageFailed: the subscriptions table is locked — try again in a moment' },
        },
      ],
    },
    {
      id: 'thread-notify-populated',
      label: 'A lead listening to three workers, one muted, and heard by the overnight reviewer',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [listed, { operation: 'threads.subscriptions', reply: { ok: true, output: lead } }],
    },
    {
      id: 'thread-notify-phone',
      label: 'The same lead on a phone',
      state: 'phone',
      viewport: 'phone',
      fixtures: [listed, { operation: 'threads.subscriptions', reply: { ok: true, output: lead } }],
    },
  ],
})
