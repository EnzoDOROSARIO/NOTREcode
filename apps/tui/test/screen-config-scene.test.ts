import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Fiber } from 'effect'
import * as Terminal from 'effect/Terminal'
import { SceneIndex, type SceneIndexEntry } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import declared from '../../../plugins/config/ui/scenes.ts'
import { sceneConnection } from '../sandbox/connection.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The `/config` screen from its scenes (`plans/sandbox.md` §4.6, §5C): the real TUI, the real `config` {@link ScreenSpec},
 * and the `config-populated` declaration's fixtures behind the fake kernel — the same scene the terminal viewer opens and
 * the feature's `evidence.tui` names. The snapshots are the renderer's own text at the two sizes the plan names, so a
 * layout change shows up as a diff of a file no hand wrote.
 */

const root = new URL('../../../', import.meta.url).pathname

/** The declaration the viewer and this test both open: discovered from the repository, never a second fixture copy. */
const populated = (index: ReadonlyArray<SceneIndexEntry>) => {
  const entry = index.find(each => each.scenes.plugin === 'config')
  assert.isDefined(entry, 'plugins/config/ui/scenes.ts is discovered')
  // The index is what the feature check and the capture runner read: it must carry the declaration itself, not a copy.
  assert.deepStrictEqual(entry.scenes, declared, 'the discovered entry is the declaration in plugins/config/ui/scenes.ts')
  const found = entry.scenes.scenes.find(scene => scene.id === 'config-populated')
  assert.isDefined(found, 'plugins/config/ui/scenes.ts declares config-populated')
  return found
}

/** The real screen at one size: `/config` typed into the composer, its rows from the scene, compared with its snapshot. */
const render = (columns: number, rows: number) =>
  Effect.gen(function* () {
    const index = yield* SceneIndex.discover(root)
    const scene = populated(index)
    const kernel = yield* SceneKernel.make({ scene: scene.id, fixtures: scene.fixtures })
    const term = yield* makeTestTerminal({ columns, rows })
    const frames = yield* makeFrames
    const tui = yield* runTui({ connection: sceneConnection({ kernel }), color: '256', onFrame: frames.onFrame }).pipe(
      Effect.provideService(Terminal.Terminal, term.terminal),
      Effect.forkScoped,
    )
    yield* frameMatching(frames, seen => seen.model.connection === 'ready', 'the ready connection')
    yield* term.type('/config')
    yield* term.press('return')
    const opened = yield* frameMatching(
      frames,
      seen => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'config' && seen.text.includes('auto-edit · installation'),
      'the config rows from the scene',
    )
    assert.include(opened.text, 'false · project', 'the second changed value names the layer that set it')
    assert.include(opened.text, 'true · project', 'the setting a project file writes to its default is listed too')
    // The status line and the composer read their own plugins; this scene answers what the Config screen itself asks.
    const configCalls = kernel.refusedCalls().filter(call => call.operation.startsWith('config.'))
    assert.deepStrictEqual(configCalls, [], 'the scene answers every config call the screen makes')
    yield* Effect.promise(() => expect(opened.text).toMatchFileSnapshot(`./__screens__/config-scene-${columns}x${rows}.txt`))
    yield* term.press('escape', 'ctrl+q')
    yield* Fiber.join(tui)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie)

describe('the config screen from its scenes', () => {
  it.live('draws the populated scene at 80x24', () => render(80, 24), 20_000)
  it.live('draws the populated scene at 120x40', () => render(120, 40), 20_000)
})
