import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { localConnection } from '@notrecode/sdk'
import { Effect } from 'effect'
import { runCommand } from '../src/app/commands.ts'
import { FeatureRegistry } from '../src/app/features/index.ts'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { Timeline } from '../src/app/timeline.ts'
import { Update } from '../src/app/update.ts'
import { scratchHome } from './harness.ts'

/** An answer's named comment (a NOTREui card) in the terminal: its content as text once its plugin's module is loaded. */

const message = (text: string): Model['messages'][number] => ({
  id: 'm1',
  thread: 't1',
  seq: 1,
  parts: [{ _tag: 'Text', text }],
  author: { kind: 'agent', id: 'claude-code', installation: null },
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

const human = { id: 'local', kind: 'human' as const, installation: null }

const thread: Model['threads'][number] = {
  id: 't1',
  title: 'one',
  project: null,
  createdBy: human,
  createdAt: 0,
  updatedAt: 0,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
}

const answer =
  'The build is faster.\n\n<!--notreui\nroot = Card("Build", [Metrics([Metric("Lint", "9 s", "-32 s")])])\n-->\n\nOne step left.\n\n<!--nobody\nhidden words\n-->'

const drawn = (model: Model) =>
  Timeline.of(model, 80, darkTheme)
    .rows.map(row =>
      row.spans
        .map(span => span.text)
        .join('')
        .trim(),
    )
    .filter(row => row !== '')

describe('a named comment in the terminal', () => {
  it.effect('is drawn as its plugin’s text once loaded, and one no plugin reads stays hidden', () =>
    Effect.gen(function* () {
      const model: Model = {
        ...TuiModel.initial({ width: 100, height: 30, channel: 'local' }),
        connection: 'ready',
        selected: 't1',
        messages: [message(answer)],
      }
      // The module may be loaded already (files share one registry): what is drawn follows the model alone.
      yield* FeatureRegistry.load('notreui')
      assert.notInclude(drawn(model).join('\n'), 'Lint')
      const loaded = Update.apply(model, { _tag: 'CommentLoaded', feature: 'notreui' }).model
      const rows = drawn(loaded)
      assert.deepStrictEqual(rows.slice(-4), ['The build is faster.', 'Build', '• Lint: 9 s (-32 s)', 'One step left.'])
      assert.notInclude(rows.join('\n'), 'hidden words')
    }),
  )

  it('opening a thread asks for each comment module once', () => {
    const model: Model = { ...TuiModel.initial({ width: 100, height: 30, channel: 'local' }), connection: 'ready', threads: [thread] }
    const asked = (from: Model) => Update.apply(from, { _tag: 'ThreadSelect', id: 't1' }).commands.filter(command => command._tag === 'LoadComment')
    assert.deepStrictEqual(asked(model), [{ _tag: 'LoadComment', feature: 'notreui' }])
    assert.deepStrictEqual(asked({ ...model, comments: ['notreui'] }), [])
  })

  it.layer(NodeServices.layer)(it => {
    it.effect('a module that loads is reported to the model, and one that does not is said out loud', () =>
      Effect.gen(function* () {
        const home = yield* scratchHome({})
        const connection = localConnection({ home, project: null, pluginLoad: 'off', capabilities: [] })
        yield* Effect.addFinalizer(() => connection.close)
        const messages: Array<Msg> = []
        const emit = (msg: Msg) => Effect.sync(() => void messages.push(msg))
        yield* runCommand(connection, { _tag: 'LoadComment', feature: 'notreui' }, emit)
        yield* runCommand(connection, { _tag: 'LoadComment', feature: 'nobody' }, emit)
        assert.deepStrictEqual(messages[0], { _tag: 'CommentLoaded', feature: 'notreui' })
        assert.match(messages[1]?._tag === 'Failed' ? messages[1].message : '', /no plugin declares the nobody feature/u)
      }).pipe(Effect.scoped),
    )
  })
})
