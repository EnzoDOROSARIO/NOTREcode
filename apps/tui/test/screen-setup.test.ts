import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { Effect, Schema } from 'effect'
import { step } from '../src/app/loop.ts'
import { type Model, TuiModel } from '../src/app/model.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import { nextStep, setupLine, setupScreen } from '../src/app/screens/setup.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'
import { scratchHome } from './harness.ts'

/**
 * The Setup screen (`/setup`) and the line a fresh thread pane prints instead of ` no threads yet`: both read the one
 * report `onboarding.status` answers, in the web card's own words — `Skip`, `Offer again`, `Use this login` — so a fresh
 * install names its next step and its command on the terminal, and every key it offers is a typed operation
 * (golden rule 12). The report is this installation's real one on a scratch home, and the frame is the TUI's own
 * renderer's, drawn from that answer.
 *
 * The screen's row in the palette and under its `/slash` name is the lead's `screens/index.ts` hunk (U1), so these read
 * the spec through the registry's `remember`, exactly as the first `/setup` does once it loads.
 */

ScreenRegistry.remember(setupScreen)

/** The steps of `onboarding.status`, as the screen and these assertions read them. */
const Report = Schema.Struct({
  complete: Schema.Boolean,
  steps: Schema.Array(
    Schema.Struct({
      plugin: Schema.String,
      id: Schema.String,
      title: Schema.String,
      status: Schema.Literals(['done', 'todo', 'unavailable', 'skipped']),
      optional: Schema.Boolean,
      command: Schema.NullOr(Schema.String),
    }),
  ),
})

const reportOf = (output: Schema.Json) => Schema.decodeUnknownSync(Report)(output)

/** `invokeEncoded` answers untyped; a screen's boundary is typed, so the raw answer is read as the JSON it is. */
const jsonOf = (value: unknown): Schema.Json => Schema.decodeUnknownSync(Schema.Json)(value)

/**
 * Three steps probe the machine, not the home: a usable model, a signed-in subscription CLI on the PATH and the network
 * sandbox. The recorded frame leaves them out so it is the same on every host; the assertions read the full report.
 */
const hostProbed = new Set(['model-source', 'subscription-agent', 'network-sandbox'])
const RawReport = Schema.Struct({
  complete: Schema.Boolean,
  steps: Schema.Array(Schema.StructWithRest(Schema.Struct({ id: Schema.String }), [Schema.Record(Schema.String, Schema.Json)])),
})
const withoutHostProbes = (output: Schema.Json): Schema.Json => {
  const report = Schema.decodeUnknownSync(RawReport)(output)
  return { complete: report.complete, steps: report.steps.filter(entry => !hostProbed.has(entry.id)) }
}

/** The screen open on an answer its load read: the same `ScreenLoaded` the loop takes, then the frame it draws. */
const opened = (output: Schema.Json) => {
  const start: Model = {
    ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
    connection: 'ready',
    overlay: {
      _tag: 'Screen',
      id: 'setup',
      index: 0,
      rowKey: null,
      section: 0,
      rows: [],
      confirming: null,
      error: '',
      loading: true,
      query: { text: '', caret: 0 },
      filtering: false,
    },
  }
  const next = step(start, { _tag: 'ScreenLoaded', id: 'setup', query: '', output }, []).model
  return { model: next, text: Canvas.toPlainText(view(next, darkTheme).screen) }
}

/** A fresh installation: the home a first run gets, and the connection `mao` boots on it. */
const freshInstall = () =>
  Effect.gen(function* () {
    const home = yield* scratchHome({})
    const connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'], config: true })
    yield* Effect.addFinalizer(() => connection.close)
    return connection
  })

describe('the setup screen', () => {
  it.effect(
    'names the next required step and its command on a fresh install, and its frame lists every step',
    () =>
      Effect.gen(function* () {
        const connection = yield* freshInstall()
        const report = jsonOf(yield* connection.invokeEncoded('onboarding.status', {}))

        // A fresh home is not set up, and the next step it names is a required one the pane can print with its command.
        assert.isFalse(reportOf(report).complete, 'a fresh home has setup left')
        const next = nextStep(report)
        if (next === null) return yield* Effect.die(new Error('a fresh home names the next step'))
        assert.isFalse(next.optional, 'the next step it names is a required one')
        assert.strictEqual(next.status, 'todo')
        assert.strictEqual(
          setupLine(report),
          `Set up maocode: ${next.title} — ${next.command ?? 'mao setup'}`,
          'the empty thread pane’s line names the step and the command that answers it',
        )

        // The rows are grouped by status, the work left first, and the next step is the one the first press is spent on.
        const { model, text } = opened(report)
        const rows = model.overlay._tag === 'Screen' ? model.overlay.rows : []
        assert.strictEqual(rows.length, reportOf(report).steps.length, 'every step is a row')
        assert.strictEqual(rows[0]?.key, `${next.plugin}/${next.id}`, 'the next step is the first row')
        assert.include(
          rows.map(row => row.section),
          'to do',
        )
        assert.include(
          rows.map(row => row.section),
          'done',
        )

        // The frame: the work left is the section it opens on, the next step and its command are readable, and the keys
        // are the web card's own labels.
        assert.include(text, 'Setup · to do', 'the frame draws the work left first')
        assert.include(text, next.title, 'the frame names the next step')
        assert.include(text, 'mao setup', 'and the command that answers a step with none of its own')
        assert.include(text, '[s] Skip  [o] Offer again  [u] Use this login twice  [esc] close', 'the web card’s own labels, as keys')
        const recorded = opened(withoutHostProbes(report)).text
        yield* Effect.promise(() => expect(recorded).toMatchFileSnapshot('./__screens__/flow-setup-80x24.txt'))
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    // A fresh install boots every built-in plugin to answer onboarding.status: about 6 s alone, more under a loaded suite.
    30_000,
  )

  it.effect('skips a step and offers it again through the operations its keys name', () =>
    Effect.gen(function* () {
      const connection = yield* freshInstall()
      const next = nextStep(jsonOf(yield* connection.invokeEncoded('onboarding.status', {})))
      if (next === null) return yield* Effect.die(new Error('a fresh home names the next step'))
      const stepOf = (output: Schema.Json) => reportOf(output).steps.find(entry => entry.id === next.id)

      // `s` is `onboarding.skip { skipped: true }`: the step leaves the work left, and the report says so.
      yield* connection.invokeEncoded('onboarding.skip', { plugin: next.plugin, id: next.id, skipped: true })
      const skipped = jsonOf(yield* connection.invokeEncoded('onboarding.status', {}))
      assert.strictEqual(stepOf(skipped)?.status, 'skipped', 'Skip marks the step skipped')
      assert.notStrictEqual(nextStep(skipped)?.id, next.id, 'a skipped step is no longer the next one')

      // `o` is the same operation with `skipped: false`: the step is back, exactly as the web card's Offer again.
      yield* connection.invokeEncoded('onboarding.skip', { plugin: next.plugin, id: next.id, skipped: false })
      assert.strictEqual(stepOf(jsonOf(yield* connection.invokeEncoded('onboarding.status', {})))?.status, 'todo', 'Offer again puts the step back')
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  )
})
