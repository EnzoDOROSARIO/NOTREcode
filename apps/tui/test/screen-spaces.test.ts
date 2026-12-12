import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@notrecode/sdk'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Spaces screen (VISION 24, the TUI half, read-only): a space is a titled tree of Markdown pages that people and
 * agents edit together. `/spaces` lists the spaces, Enter opens the picked one's tree (`spaces.get`, indented), `/` and a
 * space's slug walk that tree row by row, `r` reads the picked page's Markdown and `h` its history. Nothing is mocked:
 * the real spaces plugin answers over SQLite, Yjs and drafts, the same operations the CLI and the web panel call. Editing
 * a page stays where a person sees the merge, in the web panel and the CLI.
 */

/** Space, page and revision ids are minted per run, and a media reference carries a digest: the snapshots keep the shape. */
const clean = (text: string) =>
  text
    .replace(/sha256:[0-9a-f]{64}/gu, 'sha256:<digest>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/[0-9a-f]{6,}[0-9a-f-]*…/gu, '<id>…')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'spaces' && seen.model.overlay.rows.length >= 1 && settled(seen)
/** The tree the filter narrowed the list to: one row per page of the space whose slug was typed. */
const inTree = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' &&
  seen.model.overlay.id === 'spaces' &&
  !seen.model.overlay.filtering &&
  seen.model.overlay.rows.some(row => row.detail.includes('/')) &&
  settled(seen)
const shows = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false }, spaces: { enabled: true } } } }

/** The page body the read view draws, including the media line a terminal cannot paint. */
const risksText = 'The parser drops the last line.\n\n![shot.png](artifact:sha256:a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f809)\n'

describe('the spaces screen', () => {
  live(
    'lists the spaces, opens the tree of the picked one, walks it by slug, reads a page and its history',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({ home, project: null })
        yield* Effect.addFinalizer(() => connection.close)
        // One space with a nested page and a sibling of the root, made through the operations the CLI calls.
        yield* connection.invokeEncoded('spaces.create', { title: 'Launch plan', scope: { kind: 'team' } })
        yield* connection.invokeEncoded('spaces.page.create', { space: 'launch-plan', title: 'Plan', text: 'Ship the launch in two weeks.' })
        yield* connection.invokeEncoded('spaces.page.create', {
          space: 'launch-plan',
          parent: 'launch-plan/plan',
          title: 'Risks',
          text: risksText,
        })
        yield* connection.invokeEncoded('spaces.page.create', { space: 'launch-plan', title: 'Notes', text: '' })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, settled, 'the ready runtime')
        yield* term.type('/spaces')
        // The slash row needs the exposed operations, which arrive after the first frame.
        yield* frameMatching(frames, seen => seen.text.includes('/spaces') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const shown = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.tools !== null, 'the spaces screen')
        assert.include(shown.text, 'Spaces · team · 1', 'the header counts the spaces and names their scope')
        assert.include(shown.text, '▭ Launch plan', 'the space is the screen’s one row')
        assert.include(shown.text, 'launch-plan · team', 'the row names the slug agents address the space by')
        assert.include(shown.text, '[⏎] Tree  [r] Read  [h] History  [/] filter  [esc] close', 'every key the screen answers is in the footer')
        yield* snapshot('spaces', shown)

        // A space row has no page to read, so the screen says where to find one instead of running nothing.
        yield* term.type('r')
        const refused = yield* frameMatching(
          frames,
          seen => seen.model.overlay._tag === 'Screen' && seen.model.overlay.error !== '',
          'the refusal on a space row',
        )
        assert.include(refused.text, 'no page on this row', 'the row names the next step instead of failing silently')

        // Enter opens the picked space's tree, as `spaces.get` answers it: one indented line per page, with its path.
        yield* term.press('return')
        const tree = yield* frameMatching(frames, seen => shows(seen, 'spaces.get'), 'the space tree')
        assert.include(tree.text, 'Launch plan · launch-plan · team', 'the tree says which space it is')
        assert.include(tree.text, '▪ Plan  launch-plan/plan', 'a root page sits at the left')
        assert.include(tree.text, '  ▪ Risks  launch-plan/plan/risks', 'a child page is indented under its parent')
        assert.include(tree.text, '▪ Notes  launch-plan/notes', 'the sibling of the root follows it')
        yield* snapshot('spaces-tree', tree)

        // `/` and the slug walk the same tree row by row, so its pages can be read and their history shown.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the list after the tree')
        yield* term.type('/launch-plan')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'Screen' && seen.model.overlay.filtering, 'the filter line')
        yield* term.press('return')
        const walked = yield* frameMatching(frames, inTree, 'the tree as rows')
        assert.include(walked.text, '▾ Plan', 'a page with children says so')
        assert.include(walked.text, '  ▪ Risks', 'the child is indented in the rows too')
        assert.include(walked.text, 'launch-plan/plan/risks', 'each row names the path agents address it by')
        assert.include(walked.text, 'launch-plan/plan · 1 page', 'a parent row counts its children')

        // `r` reads the picked page: the Markdown as stored, with the media line a terminal draws as `[media]`.
        yield* term.press('down')
        yield* term.type('r')
        const read = yield* frameMatching(frames, seen => shows(seen, 'spaces.page.read'), 'the page text')
        assert.include(read.text, 'Risks · launch-plan/plan/risks', 'the read names the page and its path')
        assert.include(read.text, 'The parser drops the last line.', 'the body is the text the plugin stored')
        assert.include(read.text, '[media] shot.png', 'a media line says so instead of drawing an image')
        assert.include(read.text, 'rev 1 · version ', 'the read names the revision a write would have to replace')
        yield* snapshot('spaces-page', read)

        // `h` shows the page's history: one revision per edit, newest first, with who wrote it and why.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the list after the read')
        yield* term.type('/launch-plan')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'Screen' && seen.model.overlay.filtering, 'the filter line again')
        yield* term.press('return')
        yield* frameMatching(frames, inTree, 'the tree again')
        yield* term.press('down')
        yield* term.type('h')
        const history = yield* frameMatching(frames, seen => shows(seen, 'spaces.page.history'), 'the page history')
        assert.include(history.text, '1 revision', 'the page was written once')
        assert.include(history.text, 'rev 1 · agent · ', 'the create is the agent-kind revision of that edit')
        assert.include(history.text, ' characters', 'the row says how big the revision is')
        yield* snapshot('spaces-history', history)

        // The same tree at a wider terminal: both sizes are the recorded evidence.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the list after the history')
        yield* term.resize(120, 40)
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the list at 120x40')
        yield* term.type('/launch-plan')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'Screen' && seen.model.overlay.filtering, 'the filter line wide')
        yield* term.press('return')
        const wide = yield* frameMatching(frames, inTree, 'the tree at 120x40')
        yield* snapshot('spaces-wide', wide)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    120_000,
  )
})
