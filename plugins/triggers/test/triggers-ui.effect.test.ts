// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Fire, Trigger } from '../src/contracts.ts'
import { Effect } from 'effect'
import { AskConfirm, LoadHistory, LoadTriggers, SetEnabled, TriggersMessage, TriggersNoDeps, triggersUrl } from '../src/ui/triggers.ts'
import Island, { Triggers } from '../src/ui/triggers.ts'
import { TriggersConfig } from '../src/settings.ts'
import * as triggersUi from '../src/ui-metadata.ts'

/**
 * Triggers: the one place every trigger is listed, thread-scoped or not, with the history of each and a
 * confirmed switch. This panel is the only view of the installation's automation. Two rows and one switch keeps the case small: the second trigger must
 * stay exactly as it was.
 */

const wait = (over: Partial<Trigger> = {}): Trigger => ({
  id: 't-wait',
  name: 'wake in 30 minutes',
  source: { type: 'timer', config: { after: '30m' } },
  where: [],
  action: { _tag: 'Wake', threadId: 't1' },
  dedupKey: null,
  rateLimit: { max: 30, perSeconds: 3600 },
  onMissed: 'latest',
  once: true,
  enabled: true,
  origin: 'api',
  file: null,
  createdBy: 'user:me',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  summary: 'in 30 minutes',
  fires: 0,
  lastFiredAt: null,
  ...over,
})

const nightly = (over: Partial<Trigger> = {}): Trigger => ({
  ...wait(),
  id: 't-nightly',
  name: 'nightly check',
  source: { type: 'cron', config: { expression: '0 3 * * *' } },
  action: { _tag: 'StartRun', kind: 'project-check', input: {} },
  once: false,
  enabled: true,
  summary: 'every day at 03:00',
  fires: 4,
  lastFiredAt: 1_700_100_000_000,
  ...over,
})

const fire = (over: Partial<Fire> = {}): Fire => ({
  id: 'f1',
  triggerId: 't-wait',
  triggerName: 'wake in 30 minutes',
  at: 1_700_000_100_000,
  outcome: 'fired',
  reason: 'source timer: 30 minutes elapsed',
  dedupKey: null,
  event: { key: null, subject: null, summary: 'in 30 minutes', data: {} },
  result: null,
  depth: 0,
  ...over,
})

const twoTriggers = TriggersMessage.Loaded({ triggers: [wait(), nightly()] })

const row = (id: string) => Locator.attr('data-trigger', id)

describe('Triggers on Effect UI', () => {
  it.effect('scene: two triggers are listed with their source and state, and switching one off asks the one confirmation', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      s.resolve(LoadTriggers, twoTriggers)
        .expect(row('t-wait'))
        .toExist()
        .expect(row('t-wait'))
        .toHaveAttribute('data-trigger-enabled', 'on')
        .expect(Locator.attr('data-trigger-summary', 't-wait'))
        .toHaveText('in 30 minutes')
        .expect(row('t-nightly'))
        .toHaveAttribute('data-trigger-enabled', 'on')
        .expect(Locator.attr('data-trigger-summary', 't-nightly'))
        .toHaveText('every day at 03:00')
        // The switch asks a person in the page dialog first: nothing is disabled by one click, and a no changes nothing.
        .click(Locator.attr('data-trigger-toggle', 't-nightly'))
        .expectExact(
          AskConfirm.make({
            title: 'Disable nightly check?',
            body: 'It stops firing; it and its history stay, and you can enable it again.',
            confirmLabel: 'Disable',
            danger: false,
          }),
        )
        .resolve(AskConfirm, TriggersMessage.Cancelled())
        .expectNone()
        .click(Locator.attr('data-trigger-toggle', 't-wait'))
        .resolve(AskConfirm, TriggersMessage.Confirmed())
        .expectExact(SetEnabled.make({ id: 't-wait', enabled: false }))
        .resolve(SetEnabled, TriggersMessage.Switched({ trigger: wait({ enabled: false }) }))
    }),
  )

  it.effect('scene: a confirmed switch disables that trigger alone, and the row says so', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      s.resolve(LoadTriggers, twoTriggers)
        .click(Locator.attr('data-trigger-toggle', 't-wait'))
        .resolve(AskConfirm, TriggersMessage.Confirmed())
        .expectExact(SetEnabled.make({ id: 't-wait', enabled: false }))
        .resolve(SetEnabled, TriggersMessage.Switched({ trigger: wait({ enabled: false, updatedAt: 1_700_000_500_000 }) }))
        .expect(row('t-wait'))
        .toHaveAttribute('data-trigger-enabled', 'off')
        .expect(row('t-nightly'))
        .toHaveAttribute('data-trigger-enabled', 'on')
        .expect(Locator.attr('id', 'triggers-notice'))
        .toHaveText('Disabled wake in 30 minutes. It keeps its history.')
        // Enabling it again is the same switch, the other way: one confirmation, the same command with `enabled: true`.
        .click(Locator.attr('data-trigger-toggle', 't-wait'))
        .resolve(AskConfirm, TriggersMessage.Confirmed())
        .expectExact(SetEnabled.make({ id: 't-wait', enabled: true }))
        .resolve(SetEnabled, TriggersMessage.Switched({ trigger: wait({ updatedAt: 1_700_000_600_000 }) }))
        .expect(row('t-wait'))
        .toHaveAttribute('data-trigger-enabled', 'on')
    }),
  )

  it.effect('scene: a row opens that trigger’s history, and a fire names its outcome and why it fired', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      s.resolve(LoadTriggers, twoTriggers)
        .click(Locator.attr('data-trigger-history', 't-wait'))
        .resolve(triggersUrl.writing, undefined)
        .expectExact(LoadHistory.make({ id: 't-wait' }))
        .resolve(
          LoadHistory,
          TriggersMessage.LoadedHistory({
            id: 't-wait',
            fires: [fire(), fire({ id: 'f2', outcome: 'deduped', reason: 'dedup key run:abc:completed already fired' })],
          }),
        )
        .expect(Locator.attr('data-fire', 'f1'))
        .toExist()
        .expect(Locator.attr('data-fire', 'f1'))
        .toHaveAttribute('data-fire-outcome', 'fired')
        .expect(Locator.attr('data-fire-reason', 'f1'))
        .toHaveText('source timer: 30 minutes elapsed')
        .expect(Locator.attr('data-fire', 'f2'))
        .toHaveAttribute('data-fire-outcome', 'deduped')
        // The other trigger's history never opened: one row at a time.
        .expect(Locator.attr('data-history', 't-nightly'))
        .toBeAbsent()
        .click(Locator.attr('data-trigger-history', 't-wait'))
        .resolve(triggersUrl.writing, undefined)
        .expect(Locator.attr('data-history', 't-wait'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: no trigger says how to make one, and a failed read is an alert instead', () =>
    Effect.gen(function* () {
      const empty = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      empty
        .resolve(LoadTriggers, TriggersMessage.Loaded({ triggers: [] }))
        .expect(Locator.attr('id', 'triggers-empty'))
        .toHaveText('No trigger yet. Ask the agent to wake this thread on a timer, or add a project trigger file.')

      // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
      const failed = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      failed
        .resolve(LoadTriggers, TriggersMessage.Failed({ message: 'OperationDenied: triggers.list is not exposed by this server' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('OperationDenied: triggers.list is not exposed by this server')
        .expect(Locator.attr('id', 'triggers-empty'))
        .toBeAbsent()
      assert.lengthOf(failed.all(Locator.attr('data-trigger', 't-wait')), 0)
    }),
  )

  it.effect('scene: a history that failed to read says nothing fired only when it read, so a failure is an alert alone', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      s.resolve(LoadTriggers, twoTriggers)
        .click(Locator.attr('data-trigger-history', 't-wait'))
        .resolve(triggersUrl.writing, undefined)
        .expectExact(LoadHistory.make({ id: 't-wait' }))
        .resolve(LoadHistory, TriggersMessage.Failed({ message: 'OperationDenied: triggers.history is not exposed by this server' }))
        // A failed read knows nothing about the fires: the alert says why, and no empty state claims there are none.
        .expect(Locator.attr('data-history', 't-wait'))
        .toExist()
        .expect(Locator.attr('data-fire-empty'))
        .toBeAbsent()
        .expect(Locator.attr('data-fire-list'))
        .toBeAbsent()
        .expect(HtmlLocator.role('alert'))
        .toHaveText('OperationDenied: triggers.history is not exposed by this server')
      // And a history that did read, with no fire, still says so. The address bar named the trigger the first scene
      // opened; clearing it makes the second scene start collapsed.
      globalThis.history.replaceState(null, '', '/')
      const empty = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      empty
        .resolve(LoadTriggers, twoTriggers)
        .click(Locator.attr('data-trigger-history', 't-wait'))
        .resolve(triggersUrl.writing, undefined)
        .expectExact(LoadHistory.make({ id: 't-wait' }))
        .resolve(LoadHistory, TriggersMessage.LoadedHistory({ id: 't-wait', fires: [] }))
        .expect(Locator.attr('data-fire-empty'))
        .toHaveText('Nothing has fired yet.')
    }),
  )
})

describe('the Triggers panel is the triggers plugin’s own panel, and Settings keeps only its configuration', () => {
  it('is listed by the plugin as a rail panel drawn by its island, and contributes no Settings section of its own', () => {
    assert.deepInclude(triggersUi.triggersPanel, { _tag: 'PanelKind', plugin: 'triggers', id: 'triggers', rail: true, opensIn: 'main' })
    assert.deepStrictEqual(triggersUi.triggersPanel.source, { _tag: 'Island', module: '@notrecode/triggers/ui/triggers' })
    assert.deepStrictEqual(
      Object.keys(triggersUi),
      [
        'remindCommand',
        'runTriggerCommand',
        'cancelTriggerCommand',
        'threadRemindersItem',
        'threadAutomationsCard',
        'threadAutomationsEntries',
        'triggersPanel',
      ],
      'the triggers list is no Settings section any more',
    )
    assert.strictEqual(Island.component, Triggers)
  })

  it('exposes the trigger options as the built-in config, so Settings › Triggers lists that form', () => {
    assert.deepStrictEqual(Object.keys(TriggersConfig.fields), [
      'maxDepth',
      'reconcileIntervalMillis',
      'restartDelayMillis',
      'supervise',
      'threadAutomations',
      'webhooks',
    ])
  })

  it.effect('draws the shared panel page: the Triggers header above its list', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      s.resolve(LoadTriggers, twoTriggers)
        .expect(Locator.attr('data-panel-header', ''))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-panel-header', ''), Locator.text('Triggers')))
        .toExist()
        .expect(Locator.attr('id', 'triggers-list'))
        .toExist()
    }),
  )

  // Writing-plugins rule 7: the Settings dialog and a Settings tab are two instances; each keeps its own read.
  it.effect('two instances keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      const second = yield* HtmlScene.make(TriggersNoDeps, {}).pipe(Effect.map(s => s.resolve(triggersUrl.reading, triggersUrl.defaults)))
      first.resolve(LoadTriggers, TriggersMessage.Failed({ message: 'boom' }))
      second.resolve(LoadTriggers, TriggersMessage.Loaded({ triggers: [] }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('id', 'triggers-empty')).toBeAbsent()
      second.expect(Locator.attr('id', 'triggers-empty')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
