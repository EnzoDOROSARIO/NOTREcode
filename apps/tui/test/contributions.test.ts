import { assert, describe, it } from '@effect/vitest'
import { TuiContributions } from '@notrecode/cli-plugin/tui'
import type { ContextCardView } from '@notrecode/runtime-contracts/context-cards'
import { type Model, TuiModel } from '../src/app/model.ts'
import { makeRawDriver } from './harness.ts'

/**
 * The TUI's slots come from the same `ui.contributions` the web reads (golden rules 15 and 16): a page command's keys and
 * operation, the thread card that needs the person, the lines above the composer and the status items, each reported by
 * the frame under the contribution that fills it.
 */

const contributions = [
  {
    _tag: 'PageCommand',
    plugin: 'checks',
    id: 'page.checks.rerun',
    title: 'Rerun checks',
    description: 'Runs the thread checks again.',
    input: {},
    authority: 'any',
    needsThread: true,
    keys: ['Mod+Shift+R', 'G C'],
    run: { _tag: 'Operation', operation: 'checks.run', input: { threadId: '{threadId}', scope: { only: '{input.only}' } } },
  },
  {
    _tag: 'PageCommand',
    plugin: 'checks',
    id: 'page.checks.retry',
    title: 'Retry',
    description: 'Retries the failed check.',
    input: {},
    authority: 'any',
    run: { _tag: 'Operation', operation: 'checks.retry', input: { threadId: '{threadId}', check: '{input.check}' } },
  },
  {
    _tag: 'PageCommand',
    plugin: 'checks',
    id: 'page.checks.panel',
    title: 'Open checks',
    description: 'Opens the checks panel.',
    input: {},
    authority: 'any',
    keys: ['Alt+1'],
    run: { _tag: 'OpenPanel', kind: 'checks.panel' },
  },
  { _tag: 'StatusItem', plugin: 'budgets', id: 'spend', query: { operation: 'budgets.status' }, label: ['{count}'] },
]

const card = (id: string, needs: string | null): ContextCardView => ({
  id: `checks.${id}`,
  plugin: 'checks',
  title: id,
  icon: null,
  needs,
  summary: `${id} summary`,
  delta: null,
  deltaTip: null,
  deltaShort: null,
  facts: [],
  rows: [{ label: 'lint', detail: 'failed', value: null, state: 'failed', since: null, new: false, divider: null, avatar: null, open: null, links: [] }],
  actions: [{ id: 'retry', title: 'Retry', icon: null, command: 'page.checks.retry', input: { check: 'lint' }, primary: true, places: false, quiet: false }],
  island: null,
  strip: 'always',
})

const open = (change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width: 120, height: 40, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  selected: 't1',
  tuiCommands: TuiContributions.commands(contributions),
  ...change,
})

const press = (id: string) => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text: '' } } }) as const

describe('the TUI reads its slots and keys from ui.contributions', () => {
  it('keeps the page commands whose run is an operation, with their keys in the terminal grammar', () => {
    const commands = TuiContributions.commands(contributions)
    assert.deepStrictEqual(
      commands.map(command => command.id),
      ['page.checks.rerun', 'page.checks.retry'],
      'a page command that opens a panel has no terminal meaning',
    )
    assert.deepStrictEqual(commands[0]?.keys, ['ctrl+shift+r'], 'Mod is ctrl; a go-to sequence has no terminal binding')
    assert.strictEqual(TuiContributions.keyOf('Alt+1'), 'meta+1')
    assert.isNull(TuiContributions.keyOf('G B'))
  })

  it('binds a key only when one plugin claims it', () => {
    const [rerun] = TuiContributions.commands(contributions)
    assert.isDefined(rerun)
    if (rerun === undefined) return
    assert.strictEqual(TuiContributions.bound([rerun], 'ctrl+shift+r')?.id, 'page.checks.rerun')
    assert.isUndefined(TuiContributions.bound([rerun, { ...rerun, plugin: 'other', id: 'page.other.rerun' }], 'ctrl+shift+r'), 'two claims: neither wins')
  })

  it("fills the open thread and the caller's fields into the operation input", () => {
    const [rerun] = TuiContributions.commands(contributions)
    if (rerun === undefined) return assert.fail('no command')
    assert.deepStrictEqual(TuiContributions.input({ command: rerun, threadId: 't1', given: { only: 'lint' } }), { threadId: 't1', scope: { only: 'lint' } })
    assert.deepStrictEqual(TuiContributions.input({ command: rerun, threadId: 't1', given: {} }), { threadId: 't1', scope: {} }, 'a missing field is left out')
    assert.isNull(TuiContributions.input({ command: rerun, threadId: null, given: {} }), 'a command that needs a thread waits for one')
  })

  it('reads the open thread’s cards again on a new plugin generation', () => {
    const tui = makeRawDriver(open())
    tui.send({ _tag: 'Generation', id: 2 })
    assert.deepInclude(tui.commands, { _tag: 'LoadCards', thread: 't1' })
  })

  it('draws the card that needs the person in tui.thread.card and the others above the composer', () => {
    const tui = makeRawDriver(open())
    tui.send({ _tag: 'CardsLoaded', thread: 't1', cards: [card('failing', '1 check failed'), card('quiet', null)] })
    const regions = Object.fromEntries(tui.frame.regions.map(region => [region.name, region.items]))
    assert.deepStrictEqual(regions['tui.thread.card'], ['checks.failing'])
    assert.deepStrictEqual(regions['tui.composer.above'], ['checks.quiet'])
    assert.include(tui.screen, '1 check failed')
    assert.include(tui.screen, 'ctrl+1 Retry')
    assert.include(tui.screen, 'quiet · quiet summary')
  })

  it('leaves out a card nobody has looked up yet, and keeps every other line', () => {
    const tui = makeRawDriver(open())
    const unknown = { ...card('cleanup', null), summary: 'Not looked up yet', rows: [], unknown: true }
    tui.send({ _tag: 'CardsLoaded', thread: 't1', cards: [unknown] })
    assert.isFalse(
      tui.frame.regions.some(region => region.name === 'tui.composer.above'),
      'no box for a line that says nothing',
    )
    tui.send({ _tag: 'CardsLoaded', thread: 't1', cards: [unknown, { ...card('empty', null), rows: [] }] })
    assert.deepStrictEqual(tui.frame.regions.find(region => region.name === 'tui.composer.above')?.items, ['checks.empty'])
  })

  it('keeps a card read that answers for another thread out of the frame', () => {
    const tui = makeRawDriver(open())
    tui.send({ _tag: 'CardsLoaded', thread: 't2', cards: [card('failing', '1 check failed')] })
    assert.notInclude(
      tui.frame.regions.map(region => region.name),
      'tui.thread.card',
    )
  })

  it("runs a card action's page command with the card's input, and a contributed key's", () => {
    const tui = makeRawDriver(open())
    tui.send({ _tag: 'CardsLoaded', thread: 't1', cards: [card('failing', '1 check failed')] })
    tui.send(press('ctrl+1'))
    assert.deepInclude(tui.commands, {
      _tag: 'RunContributed',
      operation: 'checks.retry',
      input: { threadId: 't1', check: 'lint' },
      title: 'Retry',
      thread: 't1',
    })
    tui.send(press('ctrl+shift+r'))
    assert.deepInclude(tui.commands, {
      _tag: 'RunContributed',
      operation: 'checks.run',
      input: { threadId: 't1', scope: {} },
      title: 'Rerun checks',
      thread: 't1',
    })
  })

  it('reports the status items it drew under tui.status', () => {
    const tui = makeRawDriver(open({ statusItems: [{ id: 'budgets.spend', text: '$3', tone: null }] }))
    const status = tui.frame.regions.find(region => region.name === 'tui.status')
    assert.deepStrictEqual(status?.items, ['core:status', 'budgets.spend'])
  })
})
