import { assert, describe, expect, it } from '@effect/vitest'
import { OperationDenied, resolutionError } from '@notrecode/kernel/errors'
import type { Connection } from '@notrecode/sdk/client'
import { Effect, type Schema, Stream } from 'effect'
import { runCommand } from '../src/app/commands.ts'
import { Layout } from '../src/app/layout.ts'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'
import { makeRawDriver } from './harness.ts'

/**
 * VISION 2.14: an empty thread offers the rows plugins declare (`DraftSuggestion`: the starters plugin's three tasks for
 * the current project), and picking one puts it in the composer without sending it. 2.13's terminal half is the second claim here: the composer stays fully visible at 80×24
 * and smaller. There is no first-run checklist in the TUI, so the only prompt-safety claim the terminal makes is that
 * one composer, drawn whole.
 */

const tasks = [
  { id: 'readme', title: 'Read the README', prompt: 'Read README.md and name the three entry points.', source: 'readme' },
  { id: 'scripts', title: 'Run the test suite', prompt: 'Run pnpm exec vitest run --maxWorkers=4 and report the failures.', source: 'scripts' },
  { id: 'todos', title: 'Pick the next TODO', prompt: 'List the TODO comments in src and pick the smallest fix.', source: 'todos' },
]

/** The starters plugin's declaration, as `ui.contributions` answers it: the TUI imports no plugin to read it. */
const declared = {
  _tag: 'DraftSuggestion',
  plugin: 'starters',
  id: 'tasks',
  title: 'starter tasks',
  query: { operation: 'starters.list', input: {} },
  list: 'tasks',
  row: { id: 'id', label: 'title', insert: 'prompt' },
}

const suggested = tasks.map(task => ({ source: 'starters.tasks', title: 'starter tasks', id: task.id, label: task.title, insert: task.prompt }))

const draft = (width: number, height: number, change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width, height, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  suggestions: suggested,
  ...change,
})

const screen = (model: Model): ReadonlyArray<string> => Canvas.toPlainText(view(model, darkTheme).screen).split('\n')

/**
 * A connection that answers `ui.contributions` with the declaration and the declared query with `answer`: the TUI's
 * boot read, decoded at its own boundary.
 */
const fakeConnection = (answer: (operationId: string, input: Schema.Json) => Effect.Effect<Schema.Json, unknown>): Connection => ({
  channel: 'local',
  participant: Effect.succeed({ id: 'local', kind: 'human' }),
  invoke: () => Effect.die(new Error('the suggestions test only calls operations by id')),
  stream: () => Stream.empty,
  invokeEncoded: operationId =>
    operationId === 'ui.contributions' ? Effect.succeed([declared]) : Effect.mapError(answer(operationId, {}), error => error as never),
  streamEncoded: () => Stream.empty,
  close: Effect.void,
})

const loadSuggestions = (connection: Connection): ReadonlyArray<Msg> => {
  const messages: Array<Msg> = []
  Effect.runSync(runCommand(connection, { _tag: 'LoadSuggestions' }, message => Effect.sync(() => void messages.push(message))))
  return messages
}

describe('suggested rows on the empty thread', () => {
  it('draws three named one-line rows above the composer, which stays inside the 80×24 frame', async () => {
    const model = draft(80, 24)
    const rows = screen(model)
    const layout = Layout.of(model)
    const header = rows.findIndex(row => row.includes('starter tasks'))
    assert.isAtLeast(header, 0, 'the rows have a header line')
    assert.isBelow(header, layout.composer.y, 'the block sits above the composer')
    tasks.forEach((task, index) => assert.include(rows[header + 1 + index], `ctrl+${index + 1} ${task.title}`, 'a row names the key that presses it'))
    // 2.13: the composer's box is drawn whole, both border rows inside the frame, and the timeline keeps its own area.
    assert.isAtLeast(layout.composer.y, 0)
    assert.isAtMost(layout.composer.y + layout.composer.height, model.height)
    assert.include(rows[layout.composer.y], '┌')
    assert.include(rows[layout.composer.y + layout.composer.height - 1], '└')
    assert.isAbove(layout.timeline.height, 0, 'the timeline keeps an area')
    assert.include(rows[layout.timeline.y], 'new thread', 'the timeline still draws its own header')
    // The committed frame: what 80×24 shows on a new thread, the evidence the feature map points at.
    await expect(rows.join('\n')).toMatchFileSnapshot('./__screens__/starters-80x24.txt')
  })

  it('ctrl+1 and ctrl+2 put the prompt in the composer without sending, carets at the end', () => {
    const first = makeRawDriver(draft(80, 24))
    first.send({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'ctrl+1', text: '' } } })
    assert.strictEqual(first.model.composer.text, tasks[0]?.prompt)
    assert.strictEqual(first.model.composer.caret, (tasks[0]?.prompt ?? '').length)
    assert.deepStrictEqual(first.commands, [], 'picking a suggestion never sends or creates anything')
    assert.isNull(first.model.selected, 'the draft stays a draft')

    const second = makeRawDriver(draft(80, 24))
    second.send({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'ctrl+2', text: '' } } })
    assert.strictEqual(second.model.composer.text, tasks[1]?.prompt)
    assert.strictEqual(second.model.composer.caret, (tasks[1]?.prompt ?? '').length)
    assert.deepStrictEqual(second.commands, [])
  })

  it('a click on row 3 does the same, and a digit key never eats typed text', () => {
    const tui = makeRawDriver(draft(80, 24))
    const cell = tui.find('ctrl+3 Pick the next TODO')
    tui.bytes(`\u001b[<0;${String(cell.x + 4)};${String(cell.y + 1)}M`)
    assert.strictEqual(tui.model.composer.text, tasks[2]?.prompt)
    assert.strictEqual(tui.model.composer.caret, (tasks[2]?.prompt ?? '').length)
    assert.deepStrictEqual(tui.commands, [])

    const typed = makeRawDriver(draft(80, 24, { composer: { text: 'my own first line', caret: 17 } }))
    typed.send({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'ctrl+1', text: '' } } })
    assert.strictEqual(typed.model.composer.text, 'my own first line')
  })

  it('a plain digit still types on the empty draft the rows name ctrl+1 for', () => {
    // The rows name `ctrl+1`, not `1`: plain digits reach the composer, and only the chord picks a row.
    const typed = makeRawDriver(draft(80, 24))
    typed.send({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text: '1' } } })
    assert.strictEqual(typed.model.composer.text, '1', 'a digit is a character in the draft')
    assert.deepStrictEqual(typed.commands, [])

    const picked = makeRawDriver(draft(80, 24))
    picked.send({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'ctrl+1', text: '' } } })
    assert.strictEqual(picked.model.composer.text, tasks[0]?.prompt, 'the chord picks the row instead')
  })

  it('an open thread shows no rows: they are the draft’s suggestions', () => {
    const message = {
      id: 'm1',
      thread: 't1',
      seq: 1,
      parts: [{ _tag: 'Text' as const, text: 'hello' }],
      author: { id: 'local', kind: 'human' as const, installation: null },
      onBehalfOf: null,
      correlationId: 'c',
      at: 0,
    }
    const open = draft(80, 24, { selected: 't1', messages: [message] })
    assert.notInclude(screen(open).join('\n'), 'starter tasks')
    assert.isNull(Layout.of(open).above, 'no block in the layout either')
  })

  it('a missing declared operation offers no rows and no banner; any other failure keeps the banner', () => {
    // The read still answers (`SuggestionsLoaded` with nothing), because the composer's layout depends on knowing it
    // landed: what a missing plugin must never do is paint a banner.
    const noRows = (messages: ReadonlyArray<Msg>) => messages.flatMap(message => (message._tag === 'SuggestionsLoaded' ? message.rows : []))
    const missing = loadSuggestions(
      fakeConnection(() =>
        Effect.fail(resolutionError({ operationId: 'starters.list', kind: 'UnknownOperation', involved: [], message: 'no plugin defines starters.list' })),
      ),
    )
    assert.deepStrictEqual(noRows(missing), [], 'a missing plugin offers nothing to suggest')
    assert.notInclude(screen(draft(80, 24, { suggestions: noRows(missing) })).join('\n'), '! ', 'and paints no banner')

    const unexposed = loadSuggestions(
      fakeConnection(() => Effect.fail(new OperationDenied({ operationId: 'starters.list', reason: 'not in server.expose', by: 'transport', hint: '' }))),
    )
    assert.deepStrictEqual(noRows(unexposed), [], 'an operation the server does not expose offers nothing either')
    assert.notInclude(screen(draft(80, 24, { suggestions: noRows(unexposed) })).join('\n'), '! ', 'and paints no banner')

    const broken = loadSuggestions(fakeConnection(() => Effect.fail(new Error('boom'))))
    assert.strictEqual(broken[0]?._tag, 'Failed', 'an unexpected failure keeps the banner convention')
    assert.include(broken[0]?._tag === 'Failed' ? broken[0].message : '', 'boom')
    const shown = draft(80, 24, { suggestions: [], error: broken[0]?._tag === 'Failed' ? broken[0].message : '' })
    assert.include(screen(shown).join('\n'), '! ', 'the banner is drawn in the timeline')
    assert.notInclude(screen(shown).join('\n'), 'starter tasks')
  })

  it('reads the operation the declaration names and keeps the fields its rows name', () => {
    const asked: Array<string> = []
    const loaded = loadSuggestions(
      fakeConnection(operationId => {
        asked.push(operationId)
        return Effect.succeed({ project: 'notrecode', tasks, unreadable: 0 })
      }),
    )
    assert.deepStrictEqual(asked, ['starters.list'])
    assert.strictEqual(loaded.length, 1)
    const first = loaded[0]
    assert.strictEqual(first?._tag, 'SuggestionsLoaded')
    assert.deepStrictEqual(first?._tag === 'SuggestionsLoaded' ? first.rows : [], suggested)
  })

  it('a server whose plugins declare no suggestion reads nothing else, and still says the read landed', () => {
    const messages: Array<Msg> = []
    const none: Connection = { ...fakeConnection(() => Effect.die(new Error('no query is read'))), invokeEncoded: () => Effect.succeed([]) }
    Effect.runSync(runCommand(none, { _tag: 'LoadSuggestions' }, message => Effect.sync(() => void messages.push(message))))
    // One answer, with no rows: the composer's layout waits for it, and nothing else was read (no query ran above).
    assert.deepStrictEqual(
      messages.map(message => (message._tag === 'SuggestionsLoaded' ? [message._tag, message.rows] : [message._tag])),
      [['SuggestionsLoaded', []]],
    )
  })

  it('the draft’s composer stays whole at 60×20, the smaller frame the TUI must survive', () => {
    for (const [width, height] of [
      [80, 24],
      [60, 20],
    ] as const) {
      const model = draft(width, height)
      const rows = screen(model)
      const layout = Layout.of(model)
      assert.isAtLeast(layout.composer.y, 0, `${String(width)}×${String(height)}: the composer starts inside the frame`)
      assert.isAtMost(layout.composer.y + layout.composer.height, height, `${String(width)}×${String(height)}: the composer ends inside the frame`)
      assert.include(rows[layout.composer.y] ?? '', '┌', `${String(width)}×${String(height)}: its top border is drawn`)
      assert.include(rows[layout.composer.y + layout.composer.height - 1] ?? '', '└', `${String(width)}×${String(height)}: its bottom border is drawn`)
      assert.isAbove(layout.timeline.height, 0, `${String(width)}×${String(height)}: the timeline keeps a row`)
    }
  })

  it('a defect in the read itself reports instead of silencing the boot', () => {
    const crashed = loadSuggestions(fakeConnection(() => Effect.die(new Error('unreachable'))))
    assert.strictEqual(crashed.length, 1, 'a defect is one Failed message, not a lost boot')
    assert.strictEqual(crashed[0]?._tag, 'Failed')
  })
})
