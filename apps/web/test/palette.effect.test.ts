// @vitest-environment happy-dom
import { HtmlCommand } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { OperationDenied } from '@maocode/kernel'
import type { Thread } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import {
  FocusFirstField,
  LoadTools,
  PaletteEvents,
  PaletteMessage,
  PaletteNoDeps,
  type PaletteProps,
  paletteRows,
  RunTool,
  SearchThreads,
} from '../src/web/views/palette-component.ts'
import { loadShellActions, type PaletteContext } from '../src/web/views/palette.ts'
import { loadPaletteTools, type PaletteTool } from '../src/web/views/palette-tools.ts'

/**
 * The command palette's body as an Effect UI component (`plans/30-effect-ui.md`, phase 3): its query, rows, keys, search
 * hits and generated forms are its own, and the shell hears only the command the chosen row names -- the same id a WebMCP
 * call sends -- or that it closed. The shell actions and the form code are loaded first, as the page does right after
 * boot, so the rows are the page's real ones.
 */

const context: PaletteContext = {
  threadId: 't1',
  runId: '',
  busy: false,
  runFailed: false,
  pendingApproval: null,
  pendingReview: null,
  composerOpen: true,
  canSend: false,
  canAttach: true,
  enabledPlugins: [],
  pluginsLoaded: false,
}

const props = (seed: Partial<PaletteProps> = {}): PaletteProps => ({ query: '', tool: '', error: '', context, ...seed })

const notesAdd: PaletteTool = {
  operation: 'notes.add',
  kind: 'mutation',
  description: 'Adds a note. Runs only when the user asked.',
  readOnly: false,
  destructive: false,
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  outputSchema: {},
}

const thread: Thread = {
  id: 'th-9',
  title: 'Release notes',
  project: null,
  createdBy: { id: 'web-dev', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
}

const input = Locator.attr('id', 'palette-input')

/** The rows of a palette at rest, as its own view ranks them. */
const restingRows = () =>
  paletteRows(
    {
      query: '',
      active: '',
      hits: [],
      loading: false,
      error: '',
      tools: [notesAdd],
      actionsReady: true,
      asked: [],
      queried: {},
      form: null,
      result: null,
      running: false,
    },
    context,
  )

/** A scene whose `tools.list` answered and whose query field took the focus: what a person sees after ⌘K. */
const opened = (seed: Partial<PaletteProps> = {}) =>
  Effect.gen(function* () {
    yield* loadShellActions
    yield* loadPaletteTools
    const s = yield* HtmlScene.make(PaletteNoDeps, props(seed))
    s.resolve(LoadTools, PaletteMessage.ToolsLoaded({ tools: [notesAdd] }))
    return s
  })

describe('the palette lists and runs', () => {
  it.effect('opens on the curated actions with its field focused, and asks tools.list once', () =>
    Effect.gen(function* () {
      yield* loadShellActions
      const s = yield* Story.make(PaletteNoDeps, props())
      s.expectHas(LoadTools)
        .expectHas(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(LoadTools, PaletteMessage.ToolsLoaded({ tools: [notesAdd] }))
        .check(current => {
          const rows = paletteRows(current.model, context)
          assert.isAbove(rows.length, 0)
          assert.isTrue(
            rows.every(row => row.key.startsWith('action:')),
            'the resting palette lists actions only',
          )
        })
    }),
  )

  it.effect('ArrowDown then Enter runs the second row as the shell action it stands for', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      const rows = restingRows()
      const second = rows[1]
      assert.isDefined(second)
      s.keydown(input, 'ArrowDown')
      s.expect(Locator.attr('data-value', second?.key ?? '')).toHaveAttribute('aria-selected', 'true')
      s.keydown(input, 'Enter').emitted(PaletteEvents.Ran({ command: second?.command ?? { id: 'page.thread.new', input: {} } }))
    }),
  )

  it.effect('ArrowUp from the first row wraps to the last', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      const rows = restingRows()
      const last = rows[rows.length - 1]
      s.keydown(input, 'ArrowUp')
      s.expect(Locator.attr('data-value', last?.key ?? '')).toHaveAttribute('aria-selected', 'true')
    }),
  )

  it.effect('a query searches the threads once it rests, and Enter on a thread hit opens it', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      s.type(input, 'zzz release')
      s.expectExact(SearchThreads.make({ query: 'zzz release' }))
      s.expect(Locator.attr('id', 'palette-empty')).toHaveText('Searching…')
      s.resolve(SearchThreads, PaletteMessage.FoundHits({ hits: [{ thread, snippet: 'the release', matches: 1 }] }))
      s.expect(Locator.attr('data-value', 'thread:th-9')).toExist()
      s.keydown(input, 'Enter').emitted(PaletteEvents.Ran({ command: { id: 'page.thread.open', input: { threadId: 'th-9', title: 'Release notes' } } }))
    }),
  )

  it.effect('Escape closes it', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      s.keydown(input, 'Escape').emitted(PaletteEvents.Closed())
    }),
  )

  it.effect('a refusal the shell seeded shows as an alert until the person types', () =>
    Effect.gen(function* () {
      const s = yield* opened({ error: 'the run is already finished' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.expect(HtmlLocator.role('alert')).toHaveText('the run is already finished')
      s.type(input, 'new')
      s.expectExact(SearchThreads.make({ query: 'new' }))
      s.expect(Locator.attr('id', 'palette-error')).toHaveText('')
      s.resolve(SearchThreads, PaletteMessage.FoundHits({ hits: [] }))
    }),
  )
})

describe("the palette's generated forms", () => {
  it.effect('a tool row asks the shell for page.palette.tool, whose form is what opens; a required field left empty is refused next to it', () =>
    Effect.gen(function* () {
      const listed = yield* opened()
      listed.resolve(HtmlCommand.Focus, { found: true })
      listed.type(input, 'notes add')
      listed.resolve(SearchThreads, PaletteMessage.FoundHits({ hits: [] }))
      listed
        .click(Locator.attr('data-value', 'tool:notes.add'))
        .emitted(PaletteEvents.Ran({ command: { id: 'page.palette.tool', input: { operation: 'notes.add' } } }))
      // The shell runs that command, seeds the palette on the operation, and the form opens on the seed.
      const s = yield* opened({ tool: 'notes.add' })
      s.expect(Locator.attr('data-operation', 'notes.add')).toExist()
      s.mounted(FocusFirstField)
      s.submit(Locator.attr('id', 'tool-form'))
      s.expect(HtmlLocator.role('alert')).toHaveText('fill in text')
      s.type(Locator.attr('id', 'tool-field-text'), 'hello')
      s.submit(Locator.attr('id', 'tool-form'))
      s.expectExact(RunTool.make({ operation: 'notes.add', input: { text: 'hello' } }))
      s.expect(Locator.attr('id', 'tool-run')).toBeDisabled()
      s.resolve(RunTool, PaletteMessage.ToolAnswered({ result: { operation: 'notes.add', lines: [{ status: false, text: 'n1' }], columns: [], rows: [] } }))
      s.expect(Locator.attr('id', 'tool-result')).toHaveText('n1')
      s.click(Locator.attr('id', 'tool-back'))
      s.resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('id', 'palette-list')).toExist()
    }),
  )

  it.effect('a command seeds the form of one operation, and a transport refusal names the command that can run it', () =>
    Effect.gen(function* () {
      const s = yield* opened({ tool: 'notes.add' })
      s.expect(Locator.attr('data-operation', 'notes.add')).toExist()
      s.mounted(FocusFirstField)
      s.type(Locator.attr('id', 'tool-field-text'), 'hello')
      s.submit(Locator.attr('id', 'tool-form'))
      s.expectExact(RunTool.make({ operation: 'notes.add', input: { text: 'hello' } }))
      const { failureOf } = yield* loadPaletteTools
      const refusal = failureOf(new OperationDenied({ operationId: 'notes.add', by: 'transport', reason: 'not exposed' }))
      s.resolve(RunTool, PaletteMessage.ToolFailed({ message: refusal }))
      s.expect(HtmlLocator.role('alert')).toHaveText(
        "notes.add — this browser session may not run it. Run `mao tool notes.add '<json>'` on the host, supplying the tool input.",
      )
      s.expect(Locator.attr('id', 'palette-error')).toHaveText('')
    }),
  )
})
