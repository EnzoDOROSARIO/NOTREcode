import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { IslandEvents } from '@maocode/web-plugin'
import { Config, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { runsPlugin } from '../src/index.ts'
import othersIsland, { LoadOthers, type OtherRun, Others, OthersEvents, OthersMessage, OthersNoDeps } from '../src/ui/others.ts'

/**
 * The "Other agents" panel (batch I, IN9 — Pine 0.67's sidebar): the live runs `runs.list` holds beside the thread you
 * watch, so the agents still working are one row away instead of one panel per thread. It is a panel over the operation
 * that already exists, one instance per focused thread, and two instances never share what they hold.
 */

/** One live run as `runs.list` answers it: the fixtures only vary what the panel draws. */
const run = (runId: string, over: Partial<OtherRun> = {}): OtherRun => ({
  runId,
  kind: 'agent',
  threadId: 'thread-1',
  state: 'running',
  reason: null,
  pendingApproval: null,
  pendingWait: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_004_200,
  ...over,
})

/** The panel as it draws once its read came back: what a person sees for that answer, from that focused thread. */
const scene = (runs: ReadonlyArray<OtherRun>, focused = '') =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(OthersNoDeps, {})
    s.resolve(LoadOthers, OthersMessage.Loaded({ runs: [...runs], focused }))
    return s
  })

/** Recorded output (golden rule 9): the panel's rendered text per answer, only with `MAOCODE_SCREENSHOTS=1`. */
const record = (text: string) =>
  Effect.gen(function* () {
    const enabled = Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_SCREENSHOTS')).pipe(Effect.orElseSucceed(() => Option.none())))
    if (enabled !== '1') return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.resolve(import.meta.dirname, '..', 'artifacts', 'others-ui-scenes.txt'), text)
  })

/**
 * What a scene draws, as an outline: each element with the `data-other*` marks that identify it, then its text, so the
 * recording reads as the panel does rather than as one run-together line.
 */
const drawn = (s: { get: (locator: Locator.Locator) => Locator.Node }): string => {
  const outline = (node: Locator.Node, depth: number): string => {
    const pad = '  '.repeat(depth)
    if (node.tag === undefined) return node.text === undefined ? '' : `${pad}${node.text.trim()}`
    const marks = Object.entries(node.attrs ?? {})
      .filter(([name]) => name.startsWith('data-other'))
      .map(([name, value]) => (value === undefined || value === '' ? name : `${name}=${value}`))
    const own = node.text === undefined ? '' : `${'  '.repeat(depth + 1)}${node.text.trim()}`
    const lines = [
      `${pad}<${node.tag}${marks.length === 0 ? '' : ` ${marks.join(' ')}`}>`,
      own,
      ...(node.children ?? []).map(child => outline(child, depth + 1)),
    ]
    return lines.filter(line => line !== '').join('\n')
  }
  return outline(s.get(Locator.attr('data-others-panel')), 0)
}

/**
 * The layout's `ui.contributions` seam as a fixture: the same id and shell with no entry of its own. Runs selects it by
 * id (`runs-plugin.ts`), never through `@maocode/docklayout/contracts`, so this is the kernel a runs-only installation
 * boots — and the entry still arrives.
 */
const uiContributions = defineOperation({
  id: 'ui.contributions',
  kind: 'query',
  input: Schema.Struct({ slot: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Schema.Unknown),
})

const uiSeam = definePlugin({
  id: 'ui-seam-fixture',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** A panel kind as the shell reads it: the shape the palette lists and the page loads its island from. */
const PanelKind = Schema.Struct({
  _tag: Schema.Literal('PanelKind'),
  plugin: Schema.String,
  id: Schema.String,
  title: Schema.String,
  icon: Schema.optionalKey(Schema.String),
  multiple: Schema.optionalKey(Schema.Boolean),
  source: Schema.Struct({ _tag: Schema.String, module: Schema.optionalKey(Schema.String) }),
})

/** The panel kinds one plugin contributes, decoded: an entry that is not a panel kind is not one of its panels. */
const panelsOf = (plugin: string) => (entry: unknown) => {
  const decoded = Schema.decodeUnknownOption(PanelKind)(entry)
  return decoded._tag === 'Some' && decoded.value.plugin === plugin ? [decoded.value] : []
}

describe('Other agents on Effect UI', () => {
  it.effect('the runs plugin contributes this panel, so the palette can open it and the page loads its island', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([runsPlugin(), uiSeam])
      const entries = yield* kernel.invoke(uiContributions, {})
      const others = entries.flatMap(panelsOf('runs')).filter(panel => panel.id === 'others')
      assert.deepStrictEqual(others, [
        {
          _tag: 'PanelKind',
          plugin: 'runs',
          id: 'others',
          title: 'Other agents',
          icon: 'threads',
          multiple: true,
          source: { _tag: 'Island', module: '@maocode/runs/ui/others' },
        },
      ])
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, temporaryDatabase('others-ui.db')))),
  )

  it.effect('the module the page imports for that entry is this package’s own export, and is this island', () =>
    Effect.promise(() => import('@maocode/runs/ui/others')).pipe(
      Effect.map(module => {
        // The generated import table names `othersPanel.source.module` by hand, so the export and the entry must agree.
        assert.strictEqual(module.default.events, IslandEvents)
        assert.strictEqual(module.default.component !== undefined, true)
        assert.strictEqual(module.default.component, othersIsland.component)
      }),
    ),
  )

  it.effect('the module the layout loads is the component with its one read provided, and its events schema', () =>
    Effect.sync(() => {
      assert.strictEqual(othersIsland.component, Others)
      assert.strictEqual(othersIsland.events, OthersEvents)
    }),
  )

  it.effect('scene: a live run draws its agent, its state, its age, its thread and its latest step', () =>
    Effect.gen(function* () {
      const s = yield* scene([
        run('run_running1', { kind: 'agent', threadId: 'thread-2', updatedAt: 1_700_000_004_200 }),
        run('run_approval', {
          kind: 'review',
          threadId: 'thread-3',
          state: 'waitingApproval',
          pendingApproval: { reason: 'run the migration' },
        }),
      ])
      s.expect(Locator.attr('data-other'))
        .toHaveCount(2)
        .expect(Locator.attr('data-others-list'))
        .toHaveText(/agent[\s\S]*running · 4\.2 s[\s\S]*thread thread-2[\s\S]*review[\s\S]*waitingApproval[\s\S]*thread thread-3/)
        .expect(Locator.attr('data-other-step', 'run_approval'))
        .toHaveText(/Waiting for approval: run the migration/)
        .expect(Locator.attr('data-others-count'))
        .toHaveText('2 other agents')
        .expect(Locator.attr('data-others-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: clicking a row opens that run’s thread, and a run with no thread offers no action', () =>
    Effect.gen(function* () {
      const s = yield* scene([run('run_threaded', { threadId: 'thread-2' }), run('run_headless', { threadId: null })])
      s.expect(Locator.attr('data-other-open', 'run_headless'))
        .toBeAbsent()
        .click(Locator.attr('data-other-open', 'run_threaded'))
        .emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'thread-2' } }))
    }),
  )

  it.effect('scene: nothing live draws one line, not an empty list', () =>
    Effect.gen(function* () {
      const s = yield* scene([])
      s.expect(Locator.attr('data-others-empty'))
        .toHaveText(/No other agent is live/)
        .expect(Locator.attr('data-others-list'))
        .toBeAbsent()
        .expect(Locator.attr('data-others-count'))
        .toHaveText('0 other agents')
    }),
  )

  it.effect('scene: Refresh reads again, so a panel nobody watches spends no wakeup', () =>
    Effect.gen(function* () {
      const s = yield* scene([run('run_running1', { threadId: 'thread-2' })])
      s.click(Locator.attr('data-others-refresh'))
        .expectExact(LoadOthers.make())
        .resolve(LoadOthers, OthersMessage.Loaded({ runs: [run('run_running1', { threadId: 'thread-3' })], focused: '' }))
        .expect(Locator.attr('data-other', 'run_running1'))
        .toHaveText(/thread thread-3/)
    }),
  )

  it.effect('scene: two panels keep their own focus and fold, so one collapses without the other moving', () =>
    Effect.gen(function* () {
      const runs = [run('run_aaaaaaa1', { threadId: 'thread-1' }), run('run_bbbbbbb2', { threadId: 'thread-2' }), run('run_ccccccc3', { threadId: 'thread-1' })]
      // Opening it on a thread leaves that thread's own runs out; opening it alone lists every live run.
      const focused = yield* scene(runs, 'thread-1')
      const every = yield* scene(runs)
      focused
        .expect(Locator.attr('data-other'))
        .toHaveCount(1)
        .expect(Locator.attr('data-other', 'run_aaaaaaa1'))
        .toBeAbsent()
        .expect(Locator.attr('data-other', 'run_bbbbbbb2'))
        .toExist()
      every.expect(Locator.attr('data-other')).toHaveCount(3)
      // Collapsing one instance folds its own list away and changes nothing of the other.
      focused
        .click(Locator.attr('data-others-collapse'))
        .expect(Locator.attr('data-others-list'))
        .toBeAbsent()
        .expect(Locator.attr('data-others-count'))
        .toHaveText('1 other agent')
      every.expect(Locator.attr('data-other')).toHaveCount(3).expect(Locator.attr('data-others-list')).toExist()
    }),
  )

  it.effect('scene: the two answers this test proves, rendered', () =>
    Effect.gen(function* () {
      const focused = yield* scene(
        [
          run('run_running1', { threadId: 'thread-1' }),
          run('run_background', { kind: 'workflow', threadId: 'thread-2', state: 'paused', reason: 'the user paused it' }),
          run('run_approval', { kind: 'review', threadId: 'thread-3', state: 'waitingApproval', pendingApproval: { reason: 'run the migration' } }),
        ],
        'thread-1',
      )
      const empty = yield* scene([])
      yield* record(['focused on thread-1: the other live runs', drawn(focused), '', 'nothing live', drawn(empty)].join('\n'))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
