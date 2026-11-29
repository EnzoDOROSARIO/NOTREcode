import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Config, Effect, FileSystem, Option, Path } from 'effect'
import { elsewherePanel } from '../src/ui-metadata.ts'
import elsewhereIsland, {
  Elsewhere,
  type ElsewhereAnswer,
  ElsewhereEvents,
  ElsewhereMessage,
  ElsewhereNoDeps,
  type ElsewhereRow,
  LoadElsewhere,
} from '../src/ui/elsewhere.ts'

/**
 * The "Running elsewhere" panel (batch T): what runs on the servers, peers, workers and threads this installation
 * holds an answer for, with `runs.elsewhere`'s own probe behind one button — never a timer, because asking costs a
 * round trip per peer. A row that names a thread opens it in the thread panel.
 */

/** One row as `runs.elsewhere` answers it: the fixtures only vary what the panel draws. */
const row = (id: string, over: Partial<ElsewhereRow> = {}): ElsewhereRow => ({
  id,
  title: id,
  kind: 'server',
  state: 'idle',
  thread: null,
  runs: 0,
  hint: null,
  ...over,
})

const loaded = (rows: ReadonlyArray<ElsewhereRow>, probed = false) => ElsewhereMessage.Loaded({ answer: { rows: [...rows], probed } satisfies ElsewhereAnswer })

/** The panel as it draws once its read came back: what a person sees for that answer. */
const scene = (rows: ReadonlyArray<ElsewhereRow>, probed = false) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ElsewhereNoDeps, {})
    s.resolve(LoadElsewhere, loaded(rows, probed))
    return s
  })

/** Recorded output (golden rule 9): the panel's rendered text per answer, only with `MAOCODE_SCREENSHOTS=1`. */
const record = (text: string) =>
  Effect.gen(function* () {
    const enabled = Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_SCREENSHOTS')).pipe(Effect.orElseSucceed(() => Option.none())))
    if (enabled !== '1') return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.resolve(import.meta.dirname, '..', 'artifacts', 'elsewhere-ui-scenes.txt'), text)
  })

/**
 * What a scene draws, as an outline: each element with the `data-elsewhere*` marks that identify it, then its text, so
 * the recording reads as the panel does rather than as one run-together line.
 */
const drawn = (s: { get: (locator: Locator.Locator) => Locator.Node }): string => {
  const outline = (node: Locator.Node, depth: number): string => {
    const pad = '  '.repeat(depth)
    if (node.tag === undefined) return node.text === undefined ? '' : `${pad}${node.text.trim()}`
    const marks = Object.entries(node.attrs ?? {})
      .filter(([name]) => name.startsWith('data-elsewhere'))
      .map(([name, value]) => (value === undefined || value === '' ? name : `${name}=${value}`))
    const own = node.text === undefined ? '' : `${'  '.repeat(depth + 1)}${node.text.trim()}`
    const lines = [
      `${pad}<${node.tag}${marks.length === 0 ? '' : ` ${marks.join(' ')}`}>`,
      own,
      ...(node.children ?? []).map(child => outline(child, depth + 1)),
    ]
    return lines.filter(line => line !== '').join('\n')
  }
  return outline(s.get(Locator.attr('data-elsewhere-panel')), 0)
}

describe('Running elsewhere on Effect UI', () => {
  it.effect('the module the page imports for that entry is this package’s own export, and is this island', () =>
    Effect.promise(() => import('@maocode/runs/ui/elsewhere')).pipe(
      Effect.map(module => {
        // The generated import table names `elsewherePanel.source.module` by hand, so the export and the entry must agree.
        assert.strictEqual(module.default.events, IslandEvents)
        assert.strictEqual(module.default.component !== undefined, true)
        assert.strictEqual(module.default.component, elsewhereIsland.component)
      }),
    ),
  )

  it.effect('the entry it contributes is a PanelKind whose code is its own island module', () =>
    Effect.sync(() =>
      assert.deepStrictEqual(elsewherePanel, {
        _tag: 'PanelKind',
        plugin: 'runs',
        id: 'elsewhere',
        title: 'Running elsewhere',
        icon: 'monitor',
        multiple: true,
        source: { _tag: 'Island', module: '@maocode/runs/ui/elsewhere' },
      }),
    ),
  )

  it.effect('the module the layout loads is the component with its one read provided, and its events schema', () =>
    Effect.sync(() => {
      assert.strictEqual(elsewhereIsland.component, Elsewhere)
      assert.strictEqual(elsewhereIsland.events, ElsewhereEvents)
    }),
  )

  it.effect('scene: a probed answer draws the server and the peer that did not answer, with its hint', () =>
    Effect.gen(function* () {
      const s = yield* scene(
        [
          row('server:linux', { title: 'linux' }),
          row('peer:mac-mini', {
            title: 'mac-mini',
            kind: 'peer',
            state: 'unreachable',
            hint: 'mac-mini did not answer in 2 s: check that its server is running.',
          }),
        ],
        true,
      )
      s.expect(Locator.attr('data-elsewhere'))
        .toHaveCount(2)
        .expect(Locator.attr('data-elsewhere-list'))
        .toHaveText(/server linux[\s\S]*peer mac-mini[\s\S]*did not answer in 2 s/)
        .expect(Locator.attr('data-elsewhere-hint'))
        .toHaveText(/check that its server is running/)
        .expect(Locator.attr('data-elsewhere-empty'))
        .toBeAbsent()
        .expect(Locator.attr('data-elsewhere-notice'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a local-only answer says so, so a person knows the peers were never asked', () =>
    Effect.gen(function* () {
      const s = yield* scene([row('server:linux', { title: 'linux', state: 'running', runs: 2 })])
      s.expect(Locator.attr('data-elsewhere'))
        .toHaveText(/server linux[\s\S]*running · 2 runs/)
        .expect(Locator.attr('data-elsewhere-notice'))
        .toHaveText(/Checked this installation only: Check now also asks each server and peer/)
    }),
  )

  it.effect('scene: “Check now” is the one probe, and it asks for it explicitly', () =>
    Effect.gen(function* () {
      const s = yield* scene([row('server:linux', { title: 'linux' })])
      s.click(Locator.attr('data-elsewhere-probe'))
        .expectExact(LoadElsewhere.make({ probe: true }))
        .resolve(LoadElsewhere, loaded([row('server:linux', { title: 'linux', state: 'running', runs: 1 })], true))
        .expect(Locator.attr('data-elsewhere'))
        .toHaveText(/server linux[\s\S]*running · 1 run/)
        .expect(Locator.attr('data-elsewhere-notice'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a row that names a thread opens that thread, and one that names none opens nothing', () =>
    Effect.gen(function* () {
      const s = yield* scene(
        [row('thread:abc', { title: 'fix the flaky test', kind: 'thread', thread: 'thread-abc', state: 'running' }), row('server:linux', { title: 'linux' })],
        true,
      )
      s.expect(Locator.attr('data-elsewhere-open', 'server:linux'))
        .toBeAbsent()
        .click(Locator.attr('data-elsewhere-open', 'thread:abc'))
        .emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'thread-abc' } }))
    }),
  )

  it.effect('scene: nothing elsewhere draws the empty line, not an empty list', () =>
    Effect.gen(function* () {
      const s = yield* scene([], true)
      s.expect(Locator.attr('data-elsewhere-empty'))
        .toHaveText(/Nothing runs elsewhere/)
        .expect(Locator.attr('data-elsewhere-list'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: two panels keep their own filter, so one narrows without the other moving', () =>
    Effect.gen(function* () {
      const rows = [row('server:linux', { title: 'linux' }), row('peer:mac-mini', { title: 'mac-mini', kind: 'peer' })]
      const first = yield* scene(rows, true)
      const second = yield* scene(rows, true)
      first
        .expect(Locator.attr('data-elsewhere'))
        .toHaveCount(2)
        .type(Locator.attr('data-elsewhere-filter'), 'peer')
        .expect(Locator.attr('data-elsewhere'))
        .toHaveCount(1)
        .expect(Locator.attr('data-elsewhere', 'server:linux'))
        .toBeAbsent()
      second
        .type(Locator.attr('data-elsewhere-filter'), 'linux')
        .expect(Locator.attr('data-elsewhere'))
        .toHaveCount(1)
        .expect(Locator.attr('data-elsewhere', 'peer:mac-mini'))
        .toBeAbsent()
      // The first panel still holds its own filter: a second instance changes nothing of it.
      first.expect(Locator.attr('data-elsewhere')).toHaveCount(1).expect(Locator.attr('data-elsewhere', 'peer:mac-mini')).toExist()
    }),
  )

  it.effect('scene: the three answers this test proves, rendered', () =>
    Effect.gen(function* () {
      const probed = yield* scene(
        [
          row('server:linux', { title: 'linux' }),
          row('peer:mac-mini', {
            title: 'mac-mini',
            kind: 'peer',
            state: 'unreachable',
            hint: 'mac-mini did not answer in 2 s: check that its server is running.',
          }),
          row('thread:abc', { title: 'fix the flaky test', kind: 'thread', thread: 'thread-abc', state: 'running', runs: 1 }),
        ],
        true,
      )
      const local = yield* scene([row('server:linux', { title: 'linux', state: 'running', runs: 2 })])
      const empty = yield* scene([], true)
      yield* record(
        [
          'probed answer (Check now)',
          drawn(probed),
          '',
          'local-only answer (the default read, no network)',
          drawn(local),
          '',
          'nothing elsewhere',
          drawn(empty),
        ].join('\n'),
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
