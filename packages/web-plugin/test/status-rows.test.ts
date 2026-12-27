// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { Popover, PopoverEvents } from '@effect/ui-kit'
import { describe, it } from '@effect/vitest'
import type { StatusItem } from '@notrecode/runtime-contracts/status-items'
import type { StatusRow } from '@notrecode/runtime-contracts/status-rows'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Effect } from 'effect'
import { IslandEvents } from '../src/island.ts'
import { ActOnRow, StatusRowsMessage, statusRowsComponent } from '../src/status-rows.ts'

/** The list behind the status bar's "N at work": threads by name, a press opens one (owner, 2026-12-26). */

const item = {
  _tag: 'StatusItem',
  plugin: 'runs',
  id: 'here',
  title: 'Running here',
  query: { operation: 'runs.statusLines', field: 'lines' },
  label: ['{working} at work'],
  rows: { operation: 'threads.atWork', more: 'All runs' },
  command: { command: 'page.panel.open', input: { kind: 'runs' } },
} satisfies StatusItem

const now = 1_796_490_000_000

const row = (id: string, title: string, over: Partial<StatusRow> = {}): StatusRow => ({
  id,
  title,
  detail: 'Using Read',
  at: null,
  since: now - 120_000,
  state: 'working',
  model: 'claude-code/opus',
  account: 'Work',
  depth: 0,
  parent: '',
  command: { command: 'page.thread.open', input: { threadId: id, title } },
  ...over,
})

const rows = {
  groups: [
    {
      id: 'working',
      title: 'Working',
      folded: false,
      rows: [row('t-1', 'Land the line'), row('t-2', 'Check the phone', { depth: 1, parent: 'Land the line' })],
    },
    { id: 'loose', title: 'Not in a thread', folded: true, rows: [row('run-1', 'Backup', { command: null })] },
  ],
}

const opened = Effect.map(HtmlScene.make(statusRowsComponent(item), {}), s =>
  s
    .subscription('answers', StatusRowsMessage.Answered({ text: '2 at work' }))
    .childEmit(Popover, 'status-rows', PopoverEvents.RequestedOpen({ triggerId: 'status-item-runs-here', reason: 'trigger-press' }))
    .expect(Locator.attr('data-status-rows', 'runs.here'))
    .toHaveAttribute('aria-busy', 'true'),
)

const processesItem = {
  _tag: 'StatusItem',
  plugin: 'processes',
  id: 'running',
  title: 'Processes',
  query: { operation: 'processes.statusLines', field: 'lines' },
  label: ['{words}'],
  rows: {
    operation: 'processes.statusRows',
    more: 'All processes',
    reading: 'Reading what runs…',
    empty: 'No process runs now.',
    action: { operation: 'processes.stop', label: 'Stop', doing: 'Stopping…', icon: 'stop' },
  },
  command: { command: 'page.panel.open', input: { kind: 'processes' } },
} satisfies StatusItem

const processRow = (id: string, title: string, over: Partial<StatusRow> = {}): StatusRow =>
  row(id, title, {
    state: 'running',
    model: '',
    account: '',
    detail: 'localhost:5173 · pnpm run dev',
    act: { name: id },
    command: { command: 'page.panel.open', input: { kind: 'processes', params: { process: id } } },
    ...over,
  })

const processRows = {
  groups: [
    {
      id: 't-1',
      title: 'Build the docs',
      folded: false,
      command: { command: 'page.thread.open', input: { threadId: 't-1', title: 'Build the docs' } },
      rows: [processRow('p-1', 'Build the docs'), processRow('p-2', 'Watch the files')],
    },
    {
      id: 't-2',
      title: 'Trim the bundle',
      folded: false,
      command: { command: 'page.thread.open', input: { threadId: 't-2', title: 'Trim the bundle' } },
      rows: [processRow('p-3', 'Dev server')],
    },
  ],
}

const openedProcesses = Effect.map(HtmlScene.make(statusRowsComponent(processesItem), {}), s =>
  s
    .subscription('answers', StatusRowsMessage.Answered({ text: '3 processes' }))
    .childEmit(Popover, 'status-rows', PopoverEvents.RequestedOpen({ triggerId: 'status-item-processes-running', reason: 'trigger-press' }))
    .expect(Locator.attr('data-status-rows', 'processes.running'))
    .toHaveAttribute('aria-busy', 'true'),
)

describe('a status item that lists rows', () => {
  it.effect('opens on a press, says it reads, then names each thread; a press on one opens it and closes the list', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.subscription('rows', StatusRowsMessage.Listed({ rows, now }))
        .expect(Locator.attr('data-status-row'))
        .toHaveCount(2)
        .expect(Locator.attr('data-status-row', 't-1'))
        .toHaveAttribute('data-tip', `Land the line · Using Read · Since ${TextKit.clock({ at: now - 120_000, now })} · Work`)
        .expect(Locator.attr('data-status-totals'))
        .toHaveText('')
        .expect(Locator.attr('data-status-row', 't-2'))
        .toHaveAttribute('data-depth', '1')
        .expect(Locator.attr('data-status-fold', 'working'))
        .toBeAbsent()
        .click(Locator.attr('data-status-row', 't-2'))
        .emitted(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 't-2', title: 'Check the phone' } }))
        .expect(Locator.attr('data-status-rows'))
        .toBeAbsent()
    }),
  )

  it.effect('keeps what runs outside a thread folded in one line until it is pressed', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.subscription('rows', StatusRowsMessage.Listed({ rows, now }))
        .expect(Locator.attr('data-status-row', 'run-1'))
        .toBeAbsent()
        .click(Locator.attr('data-status-fold', 'loose'))
        .expect(Locator.attr('data-status-row', 'run-1'))
        .toExist()
    }),
  )

  it.effect('counts the groups of a long list and folds each from its heading, so what is below the fold is known and near', () =>
    Effect.gen(function* () {
      const many = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => row(`${prefix}-${String(index)}`, 'A thread'))
      const groups = [
        { id: 'asks', title: 'Needs you', folded: false, rows: many('a', 1) },
        { id: 'working', title: 'Working', folded: false, rows: many('w', 6) },
        { id: 'waiting', title: 'Waiting', folded: false, rows: many('p', 4) },
        { id: 'loose', title: 'Not in a thread', folded: true, rows: many('l', 2) },
      ]
      const s = yield* opened
      s.subscription('rows', StatusRowsMessage.Listed({ rows: { groups }, now }))
        .expect(Locator.attr('data-status-totals'))
        .toHaveText('6 working · 4 waiting')
        .click(Locator.attr('data-status-fold', 'working'))
        .expect(Locator.attr('data-status-row', 'w-0'))
        .toBeAbsent()
        .expect(Locator.attr('data-status-row', 'p-0'))
        .toExist()
    }),
  )

  it.effect('says when the list could not be read and still leads to every run; a later failed read keeps the rows', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.subscription('rows', StatusRowsMessage.Listed({ rows: null, now }))
        .expect(Locator.attr('role', 'status'))
        .toHaveText('This list could not be read. Open All runs instead.')
        .subscription('rows', StatusRowsMessage.Listed({ rows, now }))
        .subscription('rows', StatusRowsMessage.Listed({ rows: null, now }))
        .expect(Locator.attr('data-status-row'))
        .toHaveCount(2)
        .click(Locator.attr('data-status-more'))
        .emitted(IslandEvents.RunCommand({ command: 'panel.open', input: { kind: 'runs' } }))
    }),
  )
})

describe('a status item whose rows act and open a thread', () => {
  it.effect('says the item’s own words while the first read runs and when there is no row', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(statusRowsComponent(processesItem), {})
      s.subscription('answers', StatusRowsMessage.Answered({ text: '0 processes' }))
        .childEmit(Popover, 'status-rows', PopoverEvents.RequestedOpen({ triggerId: 'status-item-processes-running', reason: 'trigger-press' }))
        .expect(Locator.attr('role', 'status'))
        .toHaveText('Reading what runs…')
        .subscription('rows', StatusRowsMessage.Listed({ rows: { groups: [] }, now }))
        .expect(Locator.attr('role', 'status'))
        .toHaveText('No process runs now.')
    }),
  )

  it.effect('keeps the list open with no chip text yet, showing the item title and its empty line', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(statusRowsComponent(processesItem), {})
      s.subscription('answers', StatusRowsMessage.Answered({ text: '3 processes' }))
        .childEmit(Popover, 'status-rows', PopoverEvents.RequestedOpen({ triggerId: 'status-item-processes-running', reason: 'trigger-press' }))
        .expect(Locator.attr('data-status-rows', 'processes.running'))
        .toExist()
        .subscription('answers', StatusRowsMessage.Answered({ text: null }))
        .expect(Locator.attr('id', 'status-item-processes-running'))
        .toHaveText('Processes')
        .expect(Locator.attr('data-status-rows', 'processes.running'))
        .toExist()
        .subscription('rows', StatusRowsMessage.Listed({ rows: { groups: [] }, now }))
        .expect(Locator.attr('data-status-rows', 'processes.running'))
        .toExist()
        .expect(Locator.attr('role', 'status'))
        .toHaveText('No process runs now.')
    }),
  )

  it.effect('runs the declared action with the row’s act, says it stops, then removes the row and keeps the list open', () =>
    Effect.gen(function* () {
      const s = yield* openedProcesses
      s.subscription('rows', StatusRowsMessage.Listed({ rows: processRows, now }))
        .expect(Locator.attr('data-status-act', 'p-1'))
        .toExist()
        .click(Locator.attr('data-status-act', 'p-1'))
        .expectExact(
          ActOnRow.make({
            row: 'p-1',
            title: 'Build the docs',
            operation: 'processes.stop',
            input: { name: 'p-1' },
            label: 'Stop',
          }),
        )
        .expect(Locator.attr('data-status-act', 'p-1'))
        .toBeDisabled()
        .expect(Locator.text('Stopping…'))
        .toExist()
        .resolve(ActOnRow, StatusRowsMessage.Acted({ row: 'p-1' }))
        .expect(Locator.attr('data-status-row', 'p-1'))
        .toBeAbsent()
        .expect(Locator.attr('data-status-rows', 'processes.running'))
        .toExist()
    }),
  )

  it.effect('draws the action’s failure between the list and the footer, and the row reads its detail again', () =>
    Effect.gen(function* () {
      const s = yield* openedProcesses
      s.subscription('rows', StatusRowsMessage.Listed({ rows: processRows, now }))
        .click(Locator.attr('data-status-act', 'p-1'))
        .resolve(ActOnRow, StatusRowsMessage.ActFailed({ row: 'p-1', message: 'Stop failed for Build the docs: process not found' }))
        .expect(Locator.attr('role', 'alert'))
        .toHaveText('Stop failed for Build the docs: process not found')
        .expect(Locator.attr('data-status-row', 'p-1'))
        .toExist()
        .expect(Locator.text('localhost:5173 · pnpm run dev'))
        .toExist()
        .expect(Locator.attr('data-status-act', 'p-1'))
        .toBeDisabled(false)
    }),
  )

  it.effect('keeps a stopping row disabled and saying so across a new read, while other rows stay actionable', () =>
    Effect.gen(function* () {
      const s = yield* openedProcesses
      const stop = ActOnRow.make({
        row: 'p-1',
        title: 'Build the docs',
        operation: 'processes.stop',
        input: { name: 'p-1' },
        label: 'Stop',
      })
      s.subscription('rows', StatusRowsMessage.Listed({ rows: processRows, now }))
        .click(Locator.attr('data-status-act', 'p-1'))
        .expectExact(stop)
        .keepPending(stop)
        .subscription('rows', StatusRowsMessage.Listed({ rows: processRows, now: now + 1_000 }))
        .expect(Locator.attr('data-status-act', 'p-1'))
        .toBeDisabled()
        .expect(Locator.text('Stopping…'))
        .toExist()
        .expect(Locator.attr('data-status-act', 'p-2'))
        .toBeDisabled(false)
        .expect(Locator.attr('data-status-act', 'p-3'))
        .toBeDisabled(false)
        .resolve(ActOnRow, StatusRowsMessage.Acted({ row: 'p-1' }))
        .expect(Locator.attr('data-status-row', 'p-1'))
        .toBeAbsent()
    }),
  )

  it.effect('does not greet a later open with the error of a stop that failed after the list had closed', () =>
    Effect.gen(function* () {
      const s = yield* openedProcesses
      const stop = ActOnRow.make({
        row: 'p-1',
        title: 'Build the docs',
        operation: 'processes.stop',
        input: { name: 'p-1' },
        label: 'Stop',
      })
      s.subscription('rows', StatusRowsMessage.Listed({ rows: processRows, now }))
        .click(Locator.attr('data-status-act', 'p-1'))
        .expectExact(stop)
        .keepPending(stop)
        .childEmit(Popover, 'status-rows', PopoverEvents.RequestedClose({ reason: 'escape-key' }))
        .expect(Locator.attr('data-status-rows', 'processes.running'))
        .toBeAbsent()
        .resolve(ActOnRow, StatusRowsMessage.ActFailed({ row: 'p-1', message: 'Stop failed for Build the docs: process not found' }))
        .childEmit(Popover, 'status-rows', PopoverEvents.RequestedOpen({ triggerId: 'status-item-processes-running', reason: 'trigger-press' }))
        .expect(Locator.attr('data-status-rows', 'processes.running'))
        .toExist()
        .expect(Locator.attr('role', 'alert'))
        .toBeAbsent()
    }),
  )

  it.effect('opens the group’s thread from its heading and closes the list', () =>
    Effect.gen(function* () {
      const s = yield* openedProcesses
      s.subscription('rows', StatusRowsMessage.Listed({ rows: processRows, now }))
        .expect(Locator.attr('data-status-group-open', 't-1'))
        .toHaveAttribute('aria-label', 'Open Build the docs')
        .expect(Locator.attr('data-status-group-open', 't-1'))
        .toHaveAttribute('data-tip', 'Open thread')
        .click(Locator.attr('data-status-group-open', 't-1'))
        .emitted(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 't-1', title: 'Build the docs' } }))
        .expect(Locator.attr('data-status-rows'))
        .toBeAbsent()
    }),
  )

  it.effect('draws no action or group-open button for an item that declares neither', () =>
    Effect.gen(function* () {
      const s = yield* opened
      s.subscription('rows', StatusRowsMessage.Listed({ rows, now }))
        .expect(Locator.attr('data-status-rows', 'runs.here'))
        .toExist()
        .expect(Locator.attr('data-actions'))
        .toBeAbsent()
        .expect(Locator.attr('data-status-act'))
        .toBeAbsent()
        .expect(Locator.attr('data-status-group-open'))
        .toBeAbsent()
    }),
  )
})
