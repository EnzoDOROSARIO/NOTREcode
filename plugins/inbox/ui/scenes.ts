import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { InboxItem } from '../src/contracts.ts'

/**
 * The Inbox island's scenes (`apps/web/src/web/views/islands/notification-inbox.ts`, plans/sandbox.md chunk A): no unread
 * row, the read still in flight, a read that failed, and the rows a person actually meets — a browser asking to sign in
 * (the one row that carries Approve and Deny), a run that failed, a mention, a finished run, and a plain notification
 * from a process. A scene answers `inbox.list`, so the `.effect` test, the browser showcase and the screenshot runner all
 * render the same rows through the real component.
 *
 * The sign-in request is `web-app`'s own notification (`plugins/web-app/src/notification.ts`): the same title, body,
 * subject and two actions the plugin publishes, so the row proves the Approve and Deny buttons the owner really sees. Its
 * `expiresAt` is `null`, unlike the published five minutes: `InboxActions.oneClick` compares an expiry against the wall
 * clock, and a scene's clock never moves, so a dated fixture would drop its own buttons the day that date passed.
 *
 * A moment in a capture never moves: the fixtures were written against one fixed clock. `inbox-loading` declares no
 * fixture on purpose — its read never settles, which is what the loading scene shows. `inbox-phone` draws the populated
 * rows at 390 px, where each action button is a 44 px target.
 */

const now = 1_766_000_000_000
const minute = 60_000

/** The owner every row is addressed to: a scene is one person's inbox. */
const owner = { id: 'local', kind: 'human' as const, installation: null }

const item = (input: {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly kind: InboxItem['kind']
  readonly needsYou: boolean
  readonly createdAt: number
  readonly thread?: string | null
  readonly runId?: string | null
  readonly url?: string | null
  readonly source?: InboxItem['source']
  readonly notification?: InboxItem['notification']
}): InboxItem => ({
  id: input.id,
  participant: owner,
  thread: input.thread ?? null,
  runId: input.runId ?? null,
  kind: input.kind,
  needsYou: input.needsYou,
  title: input.title,
  body: input.body,
  url: input.url ?? null,
  source: input.source ?? null,
  status: 'unread',
  createdAt: input.createdAt,
  updatedAt: input.createdAt,
  notification: input.notification ?? null,
  seenAt: null,
  archivedAt: null,
  snooze: null,
  expiresAt: null,
  resolvedAt: null,
  resolution: null,
})

/** `web-app`'s sign-in request: the id, the two-word match code and the two decisions, as the plugin publishes them. */
const signIn = item({
  id: 'inbox-web-access',
  title: 'Someone asks to sign in to 127.0.0.1:3000 · maple-otter',
  body:
    'A visitor asks to sign in. Match code maple-otter. Approve: `mao approve maple-otter` · deny: `mao deny maple-otter`. ' +
    'The request expires in five minutes.',
  kind: 'needsApproval',
  needsYou: true,
  createdAt: now - minute,
  url: '/u/web-app',
  source: { kind: 'web-app', id: 'access_7c1n' },
  notification: {
    producer: 'web-app',
    kind: 'web.access-request',
    kindVersion: 1,
    eventId: 'web.access-request:access_7c1n',
    severity: 'blocking',
    subject: { kind: 'web.access-request', id: 'access_7c1n', label: 'maple-otter' },
    actions: [
      { id: 'approve', label: 'Approve', operation: 'web.approveAccess', fields: [], style: 'primary' },
      { id: 'deny', label: 'Deny', operation: 'web.denyAccess', fields: [], style: 'danger' },
    ],
    groupKey: 'web.access-request:access_7c1n',
  },
})

/** A run that failed: a row to inspect or retry, with no one-click action of its own. */
const failedRun = item({
  id: 'inbox-run-failed',
  title: 'The run failed: Open a scene by its URL',
  body: 'The run stopped after 2 steps: the fixture does not match its output. Retry it with `mao runs retry run-scene-1`.',
  kind: 'failed',
  needsYou: true,
  createdAt: now - 20 * minute,
  thread: 't1',
  runId: 'run-scene-1',
})

const mention = item({
  id: 'inbox-mention',
  title: 'Pat mentioned you in t1',
  body: 'Can you look at the fixture the capture runner picked?',
  kind: 'mentioned',
  needsYou: true,
  createdAt: now - 40 * minute,
  thread: 't1',
})

const finished = item({
  id: 'inbox-run-finished',
  title: 'The run finished: Group the viewer list by plugin',
  body: 'Every scene of every plugin, listed under the plugin that owns it.',
  kind: 'finished',
  needsYou: false,
  createdAt: now - 90 * minute,
  thread: 't1',
  runId: 'run-scene-2',
})

const processNotice = item({
  id: 'inbox-process',
  title: 'The dev server is listening on 5173',
  body: 'The process dev-server answered on its first port.',
  kind: 'notification',
  needsYou: false,
  createdAt: now - 120 * minute,
  source: { kind: 'process', id: 'dev-server' },
})

const list = (items: ReadonlyArray<InboxItem>) => ({ ok: true as const, output: { items } })

export default defineScenes({
  plugin: 'inbox',
  scenes: [
    { id: 'inbox-empty', label: 'No unread row', state: 'empty', viewport: 'desktop', fixtures: [{ operation: 'inbox.list', reply: list([]) }] },
    { id: 'inbox-loading', label: 'Reading the inbox', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'inbox-error',
      label: 'The read failed',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'inbox.list', reply: { ok: false, error: 'InboxStorageFailure: database is locked — check the SQLite file' } }],
    },
    {
      id: 'inbox-populated',
      label: 'A sign-in request with Approve and Deny, a failed run, a mention and two notices',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [{ operation: 'inbox.list', reply: list([signIn, failedRun, mention, finished, processNotice]) }],
    },
    {
      id: 'inbox-phone',
      label: 'The inbox on a phone, its actions a 44 px target',
      state: 'phone',
      viewport: 'phone',
      fixtures: [{ operation: 'inbox.list', reply: list([signIn, failedRun, mention, finished, processNotice]) }],
    },
  ],
})
