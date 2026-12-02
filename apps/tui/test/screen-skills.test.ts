import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { skillsPlugin } from '@maocode/skills'
import { Effect, Fiber, FileSystem, Path, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Skills screen (VISION, the TUI half of rank 7): `/skills` lists what this installation and project offer, Enter
 * shows the picked skill's body (`skills.get`), `i` imports one another harness keeps (`skills.import`, listed by
 * `skills.importable`) and `x` removes it after a second press (`skills.remove`). Nothing is mocked: the real skills
 * plugin answers on a temp installation and a temp harness home, so the import below really writes and the removal
 * really deletes.
 */

const skillMd = (description: string, body: string) => `---\nname: ignored\ndescription: ${description}\n---\n\n${body}\n`

/**
 * One installed skill and one another harness keeps: the two sources `skills.list` and `skills.importable` answer from.
 * A fixed root, not a temp home: the body view prints the skill's folder, so pinning it keeps the frame a plain-text
 * snapshot. Only this test uses the directory, and it starts empty.
 */
const scratchRoot = '/tmp/maocode-tui-skills-scratch'
const installed = `${scratchRoot}/src/skills`
const harness = `${scratchRoot}/src/harness`

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.remove(scratchRoot, { recursive: true }).pipe(Effect.ignore)
  // Removed with the test's scope: the run's leak check fails on a /tmp/maocode-* directory the run left behind.
  yield* Effect.addFinalizer(() => fs.remove(scratchRoot, { recursive: true }).pipe(Effect.ignore))
  const write = (file: string, text: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* fs.writeFileString(file, text)
    })
  yield* write(path.join(installed, 'release', 'SKILL.md'), skillMd('Cut a release with a changelog.', '# Release\n\nRun scripts/tag.sh.'))
  yield* write(path.join(installed, 'release', 'reference.md'), 'Tag format: vMAJOR.MINOR.PATCH.\n')
  yield* write(
    path.join(harness, '.claude', 'skills', 'draft', 'SKILL.md'),
    skillMd('Draft a changelog entry from the merged changes.', '# Draft\n\nWrite the entry.'),
  )
})

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'skills' && seen.model.overlay.rows.length >= 2 && settled(seen)
const onRow = (seen: Seen, key: string) => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rowKey === key
const armedWith = (seen: Seen, key: string) => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === key
/** The row is in the list, on the cursor or not: a reload keeps the row it was on, not always the one it added. */
const listed = (seen: Seen, key: string) => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rows.some(row => row.key === key)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI loop and its frame waits run on it, so `it.live` is what the frames need. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the skills screen', () => {
  live(
    'lists the installed and importable skills, shows one with Enter, imports it and removes it after a second press',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* scratch
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false }, skills: { enabled: false } } } })
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [skillsPlugin({ installed, project: [], harnessHome: harness, expose: false })],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready', 'the ready connection')

        // `/skills` reads `skills.list`, then `skills.importable`: one row per skill, its section where it lives.
        yield* term.type('/skills')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen, 'the skill rows')
        assert.include(opened.text, 'Skills · installed · 2', 'the title counts every row and names the section the cursor is in')
        assert.include(opened.text, '● release', 'an installed skill is a filled dot')
        assert.include(opened.text, 'installed · Cut a release with a changelog.')
        assert.include(opened.text, '+ draft', 'a skill another harness keeps is a row of its own')
        assert.include(opened.text, 'claude · new', 'the row says where it comes from and whether importing it adds one')
        assert.include(opened.text, '[⏎] Show  [i] Import twice  [x] Remove twice  [esc] close')
        yield* snapshot('skills', opened)

        // Enter shows the body: `skills.get`, the SKILL.md instructions and the files the skill keeps.
        yield* term.press('return')
        const body = yield* frameMatching(frames, seen => shows(seen, 'Run scripts/tag.sh.'), 'the skill body')
        assert.include(body.text, 'skills.get', 'the result names the operation it ran')
        assert.include(body.text, 'files: SKILL.md, reference.md')
        yield* snapshot('skills-body', body)

        // Esc goes back to the list, still on the row that was picked.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => onRow(seen, 'skill:release'), 'the list again')

        // `i` on the importable row asks first, then copies it into <home>/skills.
        yield* term.type('j')
        yield* frameMatching(frames, seen => onRow(seen, 'import:claude:draft'), 'the picker on the importable row')
        yield* term.type('i')
        const armed = yield* frameMatching(frames, seen => armedWith(seen, 'i'), 'the armed import')
        assert.include(armed.text, 'press i again to run it · any other key cancels')
        assert.isFalse(yield* fs.exists(path.join(installed, 'draft')), 'the first press runs nothing')
        yield* snapshot('skills-armed', armed)

        yield* term.type('i')
        const imported = yield* frameMatching(frames, seen => listed(seen, 'skill:draft'), 'the imported skill')
        assert.include(imported.text, '● draft', 'the imported skill is an installed row now')
        assert.include(imported.text, 'installed · Draft a changelog entry from the merged')
        assert.notInclude(imported.text, '+ draft', 'and it is no longer offered as an import')
        assert.isTrue(yield* fs.exists(path.join(installed, 'draft', 'SKILL.md')), 'the import wrote the skill folder')
        yield* snapshot('skills-imported', imported)

        // `x` removes the installed skill after a second press, and the list comes back without it.
        yield* term.type('k')
        yield* frameMatching(frames, seen => onRow(seen, 'skill:draft'), 'the picker on the imported skill')
        yield* term.type('x')
        const arming = yield* frameMatching(frames, seen => armedWith(seen, 'x'), 'the armed removal')
        assert.include(arming.text, 'press x again to run it · any other key cancels')
        yield* term.type('x')
        const removed = yield* frameMatching(
          frames,
          seen => listed(seen, 'skill:release') && !listed(seen, 'skill:draft'),
          'the list without the imported skill',
        )
        assert.include(removed.text, '+ draft', 'the harness still keeps it, so it is offered as an import again')
        assert.isFalse(yield* fs.exists(path.join(installed, 'draft')), 'the removal deleted the skill folder')
        yield* snapshot('skills-removed', removed)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop, with skills on a temp home: about 5 s here.
    30_000,
  )
})
