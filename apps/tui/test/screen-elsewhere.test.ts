import { assert, describe, expect, it } from '@effect/vitest'
import type { Schema } from 'effect'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { Slash } from '../src/app/slash.ts'
import { darkTheme } from '../src/app/theme.ts'
import { Update } from '../src/app/update.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'

/**
 * What runs elsewhere (`plans/work/team-space.md`, batch T): `runs.elsewhere` reads, without one network call, every
 * source this installation already holds — its servers, the machines it paired, the fleet's workers, the shared threads
 * cached from a peer, the team feed cached from a teammate (`team.requests` aside) — and `p` probes them, which is the
 * only press that spends time on the network. The frames below come from the real transition and the real view, so a row
 * here is a row the terminal draws; a remote connection offers the screen only while it exposes `runs.elsewhere`.
 */

const threadResource = 'mao://z6Mkowner/thread/t-1'

const key = (id: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text: '' } } })
const char = (text: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } })

const tool = (operation: string) => ({
  operation,
  kind: 'query' as const,
  description: 'What runs elsewhere.',
  readOnly: true,
  destructive: false,
  inputSchema: {},
  outputSchema: {},
})

const model = (options: { readonly exposed: boolean; readonly channel?: 'local' | 'remote' }): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: options.channel ?? 'local' }),
  connection: 'ready',
  me: 'local',
  tools: options.exposed ? [tool('runs.elsewhere')] : [tool('threads.list')],
  focus: 'composer',
})

const type = (start: Model, text: string): Model => {
  let next = start
  for (const character of text) next = Update.apply(next, char(character)).model
  return next
}

const sharedThread = { owner: 'Ada', threadId: threadResource, title: 'Fix the watcher race', state: 'running', updatedAt: 0 }

/**
 * What this installation already knows, in the shape `runs.elsewhere` really answers (`ElsewhereReport`, decoded by the
 * operation's own schema in the screen): a paired server, a peer that did not answer, one shared thread, no probe.
 */
const cached: Schema.Json = {
  servers: [{ name: 'vps' }],
  machines: null,
  workers: null,
  shared: [sharedThread],
  team: null,
  runs: null,
  unreachable: [{ name: 'studio', reason: 'Run `mao pairing list` on that machine and reopen the app.' }],
}

/** The same sources once a probe answered: the run the studio machine is on joins the shared thread. */
const probed: Schema.Json = {
  servers: [{ name: 'vps' }],
  machines: null,
  workers: null,
  shared: [sharedThread],
  team: null,
  runs: [{ owner: 'studio', threadId: 'mao://z6Mkpeer/thread/t-9', title: 'Probe the watcher', state: 'running', updatedAt: 0 }],
  unreachable: [],
}

const nothing: Schema.Json = { servers: null, machines: null, workers: null, shared: null, team: null, runs: null, unreachable: [] }

/** The frame the view really draws for a model, as the terminal shows it. */
const frameOf = (start: Model): string => Canvas.toPlainText(view(start, darkTheme).screen)

/** `/elsewhere` opened and answered with `output`, through the real transition. */
const screenWith = (output: Schema.Json): Model =>
  Update.apply(Update.apply(type(model({ exposed: true }), '/elsewhere'), key('return')).model, {
    _tag: 'ScreenLoaded',
    id: 'elsewhere',
    query: '',
    output,
  }).model

describe('the elsewhere screen', () => {
  it('the /elsewhere name appears only while the connection offers runs.elsewhere', () => {
    const names = (options: { readonly exposed: boolean; readonly channel?: 'local' | 'remote' }) =>
      Slash.rows({ ...model(options), composer: { text: '/', caret: 1 } }).map(row => row.name)
    assert.notInclude(names({ exposed: false }), 'elsewhere', 'a local install whose runs plugin is off shows no dead screen')
    assert.include(names({ exposed: true }), 'elsewhere')
    assert.notInclude(names({ exposed: false, channel: 'remote' }), 'elsewhere', 'a remote shows no dead screen')
    assert.include(names({ exposed: true, channel: 'remote' }), 'elsewhere')
  })

  it('reads runs.elsewhere without a probe, and groups what it already knows by source', () => {
    const opened = Update.apply(type(model({ exposed: true }), '/elsewhere'), key('return'))
    assert.deepStrictEqual(opened.commands, [{ _tag: 'LoadScreen', id: 'elsewhere', operation: 'runs.elsewhere', input: {}, query: '' }])
    const screen = screenWith(cached)
    if (screen.overlay._tag !== 'Screen') return expect.fail('the screen overlay is open')
    assert.deepStrictEqual(
      screen.overlay.rows.map(row => row.section),
      ['servers', 'machines', 'threads'],
    )
    assert.deepStrictEqual(
      screen.overlay.rows.map(row => row.label),
      ['· vps', '✗ studio', '▶ Fix the watcher race'],
    )
    assert.include(screen.overlay.rows[1]?.detail ?? '', 'Run `mao pairing list`', 'a silent machine names the next step')

    const frame = frameOf(screen)
    assert.include(frame, 'Elsewhere · servers · 3', 'the title names the section Tab is in and the source count')
    assert.include(frame, '✗ studio')
    assert.include(frame, '[p] Probe  [esc] close', 'p is the one press that spends time on the network')
  })

  it('p probes every source once and lines up what answered', () => {
    const opened = screenWith(cached)
    const asked = Update.apply(opened, char('p'))
    const command = asked.commands[0]
    assert.strictEqual(command?._tag, 'ScreenAction')
    if (command?._tag !== 'ScreenAction') return
    assert.strictEqual(command.operation, 'runs.elsewhere')
    assert.deepStrictEqual(command.input, { probe: true })
    assert.strictEqual(command.after, 'result')

    const text = command.format?.(probed) ?? ''
    assert.include(text, 'probed · 3 sources · 2 running', 'the result says it probed, how many sources answered and how many run')
    assert.include(text, '▶ Probe the watcher · studio', 'the run the probe found is listed with the machine it runs on')
    const result = Update.apply(asked.model, {
      _tag: 'ScreenActionDone',
      id: 'elsewhere',
      operation: 'runs.elsewhere',
      text,
      isError: false,
      after: 'result',
      input: { probe: true },
      pollMs: 0,
      patch: false,
    }).model
    assert.strictEqual(result.overlay._tag, 'OpResult')
    const frame = frameOf(result)
    assert.include(frame, 'runs.elsewhere', 'the result names the operation it ran')
    assert.include(frame, 'probed · 3 sources · 2 running')
    assert.include(frame, '[esc] close', 'the result names the key that returns to the rows')
  })

  it('Enter opens the thread a running row names', () => {
    const opened = screenWith(cached)
    const moved = Update.apply(Update.apply(Update.apply(opened, char('j')).model, char('j')).model, key('return')).model
    assert.strictEqual(moved.selected, threadResource)
  })

  it('with nothing to report, one row says what the next press does', () => {
    const empty = screenWith(nothing)
    if (empty.overlay._tag !== 'Screen') return expect.fail('the screen overlay is open')
    assert.strictEqual(empty.overlay.rows.length, 1)
    assert.strictEqual(empty.overlay.rows[0]?.label, 'Nothing runs elsewhere')
    assert.include(empty.overlay.rows[0]?.detail ?? '', 'mao servers list', 'the empty row names where the places come from')
    const frame = frameOf(empty)
    assert.include(frame, 'Nothing runs elsewhere')
    assert.include(frame, '[p] Probe')
  })
})
