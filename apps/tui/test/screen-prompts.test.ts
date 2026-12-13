import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@notrecode/sdk'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { contributedScreens } from '../src/app/screens.gen.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Prompts screen: the saved prompt library a person keeps, `/prompts` lists it, `/` narrows it with the plugin's own
 * search, Enter shows one body, `s` opens the form that saves one and `x` removes one after a second press. Copy is the
 * result view's own `c` (OSC 52), so nothing here types into a thread: pasting a prompt is the composer's business.
 *
 * Nothing is mocked: the real prompt-stash plugin answers over SQLite in a scratch home, with the prompts written through
 * the same `prompts.save` the form calls.
 */

/** Parse and revision ids and the edit stamps are minted per run: the snapshots keep the shape, with those folded. */
const clean = (text: string) =>
  text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/[0-9a-f]{6,}[0-9a-f-]*…/gu, '<id>…')
    // The whole stamp and the bare date: a row that fits cuts the minutes off, and the date alone is still the day it ran.
    .replace(/\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?/gu, '<time>')
    .replace(/\b\d{13}\b/gu, '<time>')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'prompts' && seen.model.overlay.rows.length >= 1 && settled(seen)
const inForm = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpForm' && seen.model.overlay.tool.operation === operation && settled(seen)
const shows = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The prompt library is off by default (`plugins/prompt-stash/src/builtin.ts`): this installation turns it on, as a pack with prompts does. */
const config = { plugins: { builtin: { inbox: { enabled: false }, 'prompt-stash': { enabled: true } } } }

const reviewText = 'Review the diff before merging.\nCheck the edge cases a test would catch.'
const notesText = 'Summarize the changes since the last tag.'
const promptId = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`

describe('the prompts screen', () => {
  it('is declared in the plugin manifest, so the palette and /prompts resolve without loading its code', () => {
    const declared = contributedScreens.find(screen => screen.screen === 'prompts')
    assert.isDefined(declared, 'the prompt-stash plugin declares its screen in its manifest row')
    assert.strictEqual(declared?.title, 'Prompts')
    assert.strictEqual(declared?.slash, 'prompts')
    assert.deepStrictEqual(declared?.operations, ['prompts.list', 'prompts.save', 'prompts.remove'])
    assert.strictEqual(typeof declared?.load, 'function', 'the module is a thunk, imported when the screen opens')
    assert.isDefined(ScreenRegistry.entries({ channel: 'local', selected: null, tools: null }).find(entry => entry.id === 'prompts'))
  })

  live(
    'lists both saved prompts, narrows them with /, shows one, saves one and removes one after a second press',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({ home, project: null, capabilities: [] })
        yield* Effect.addFinalizer(() => connection.close)
        // Two prompts through the operation the form calls; the review is newer, so it opens the list. Both saves can land
        // in one millisecond, where the library breaks the tie by id: fixed ids keep the review first either way.
        yield* connection.invokeEncoded('prompts.save', { id: promptId(2), title: 'Release notes', text: notesText, expectedRevision: null })
        yield* connection.invokeEncoded('prompts.save', { id: promptId(1), text: reviewText, expectedRevision: null })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const copied: Array<string> = []
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame, onCopy: text => Effect.sync(() => copied.push(text)) }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, settled, 'the ready runtime')
        yield* term.type('/prompts')
        // The slash rows need the exposed operations, which arrive after the first frame.
        yield* frameMatching(frames, seen => seen.text.includes('/prompts') && seen.model.tools !== null, 'the slash row')
        yield* term.press('return')
        const shown = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.tools !== null, 'the prompts screen')
        assert.include(shown.text, 'Release notes', 'the newest prompt opens the list')
        assert.include(shown.text, 'Review the diff before merging.', 'the prompt saved from its first line follows')
        assert.include(shown.text, 'character', 'each row says how much its body holds')
        yield* snapshot('prompts', shown)

        // `/` narrows the list with `prompts.list` itself: the plugin's own matcher answers, not a filter of the rows.
        yield* term.type('/')
        yield* term.type('release')
        const narrowed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rows.length === 1,
          'the narrowed list',
        )
        assert.include(narrowed.text, 'Release notes')
        assert.notInclude(narrowed.text, 'Review the diff before merging.', 'the prompt the query does not match is gone')
        yield* snapshot('prompts-narrowed', narrowed)

        // Esc leaves the filter line and keeps the narrowed rows; Enter then shows that prompt's body.
        yield* term.press('escape')
        yield* term.press('return')
        const body = yield* frameMatching(frames, seen => shows(seen, 'prompts.list') && seen.text.includes('Summarize'), 'the prompt body')
        assert.include(body.text, notesText, 'the result view is the body itself')
        // `c` in the result view copies it: the same OSC 52 path every screen's result uses.
        yield* term.type('c')
        yield* frameMatching(frames, () => copied.includes(notesText), 'the copied body')
        yield* snapshot('prompts-body', body)

        // The wide frame is the second piece of evidence, at the size a desk terminal has.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the body')
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* snapshot('prompts-wide', wide)
        yield* term.resize(80, 24)
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 80, 'the narrow frame again')

        // `s` opens the save form on the real operation; Enter runs it once and the note it wrote comes back.
        yield* term.press('escape')
        yield* term.type('/prompts')
        yield* frameMatching(frames, seen => seen.text.includes('/prompts') && seen.model.tools !== null, 'the slash row again')
        yield* term.press('return')
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rows.length === 2, 'both prompts')
        yield* term.type('s')
        const form = yield* frameMatching(frames, seen => inForm(seen, 'prompts.save'), 'the save form')
        assert.include(form.text, 'prompts.save')
        yield* snapshot('prompts-save-form', form)
        // A screen action's form opens its caret after the first brace; eight rights put it inside the empty `text`
        // value of `{"text":"","expectedRevision":null}`, so what is typed becomes that value and the document stays JSON.
        yield* term.press('right', 'right', 'right', 'right', 'right', 'right', 'right', 'right')
        yield* term.type('Check the changelog before tagging.')
        yield* term.press('return')
        const saved = yield* frameMatching(frames, seen => shows(seen, 'prompts.save'), 'the save result')
        yield* snapshot('prompts-saved', saved)

        // The save form's result is its own view: Esc closes it, and `/prompts` reads the library the write left.
        yield* term.press('escape')
        yield* term.type('/prompts')
        yield* frameMatching(frames, seen => seen.text.includes('/prompts') && seen.model.tools !== null, 'the slash row after the save')
        yield* term.press('return')
        yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rows.length === 3,
          'the three prompts',
        )

        // `x` asks first, runs nothing on the first press, and removes the prompt on the second: the row disappears.
        yield* term.type('x')
        const armed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === 'x',
          'the armed removal',
        )
        assert.include(armed.text, 'press x again to run it · any other key cancels')
        // SAFETY: `prompts.list` answers `{ prompts: SavedPrompt[] }`; this test counts them.
        const before = (yield* connection.invokeEncoded('prompts.list', {})) as { readonly prompts: ReadonlyArray<unknown> }
        assert.strictEqual(before.prompts.length, 3, 'the first press removed nothing')
        yield* snapshot('prompts-remove-armed', armed)

        yield* term.type('x')
        const removed = yield* frameMatching(frames, seen => shows(seen, 'prompts.remove'), 'the removal result')
        assert.include(removed.text, 'no read brings the old body back')
        yield* snapshot('prompts-removed', removed)

        // The library itself lost one prompt, and the two the test wrote are untouched.
        // SAFETY: the same `prompts.list` output, read once more: the prompt is gone from the store, not just the frame.
        const after = (yield* connection.invokeEncoded('prompts.list', {})) as {
          readonly prompts: ReadonlyArray<{ readonly title: string; readonly text: string }>
        }
        assert.strictEqual(after.prompts.length, 2, 'one prompt left the library')
        assert.include(
          after.prompts.map(prompt => prompt.text),
          notesText,
          'the release notes the screen showed are still stored',
        )

        // The removal's result leaves one Esc on the screen it came from: the second closes it, then ctrl+q quits.
        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // The TUI boots a runtime over SQLite and drives the screen at two sizes: the budget covers the engine, not a sleep.
    60_000,
  )
})
