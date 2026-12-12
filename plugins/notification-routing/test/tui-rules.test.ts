import { assert, describe, it } from '@effect/vitest'
import type { ScreenRow } from '@notrecode/cli-plugin/tui'
import type { PreferencesView } from '../src/contracts.ts'
import rulesScreen, { quietOn } from '../src/tui/rules.ts'

/**
 * The TUI's Notification rules screen: the same settings as the web section, as rows a person moves through with Tab
 * (quiet hours, one section per interruption channel, muted items) and one key per write.
 */
const view: PreferencesView = {
  rules: [{ kind: '*', subject: { kind: 'thread', id: 't1' }, channel: '*', decision: 'muted', device: null, updatedAt: 1 }],
  quietWindows: [{ quiet: { zone: 'Europe/Paris', days: ['saturday', 'sunday'], start: '23:00', end: '09:00' }, device: null, updatedAt: 1 }],
  channels: ['desktop', 'in-app'],
  kinds: [{ id: 'budgets.exceeded', title: 'A budget is exceeded', severity: 'failed' }],
  effective: [
    { kind: '*', channel: 'desktop', decision: 'enabled', reason: 'default' },
    { kind: '*', channel: 'in-app', decision: 'enabled', reason: 'default' },
    { kind: 'budgets.exceeded', channel: 'desktop', decision: 'muted', reason: 'mute' },
    { kind: 'budgets.exceeded', channel: 'in-app', decision: 'enabled', reason: 'default' },
  ],
  urgencyAdvice: 'off',
}

const action = (key: string) => {
  const found = rulesScreen.actions.find(each => each.key === key)
  assert.isDefined(found, `key ${key} is declared`)
  if (found === undefined) throw new Error(key)
  return found
}

const rowOf = (rows: ReadonlyArray<ScreenRow>, key: string) => {
  const found = rows.find(row => row.key === key)
  assert.isDefined(found, `row ${key} is listed`)
  if (found === undefined) throw new Error(key)
  return found
}

describe('the TUI Notification rules screen', () => {
  it('lists quiet hours, each kind under each interruption channel, and the muted items, in sections', () => {
    const rows = rulesScreen.rows(view)
    assert.deepStrictEqual(
      rows.map(row => [row.section, row.label, row.detail]),
      [
        ['quiet hours', 'Quiet hours', 'Weekends, 23:00–09:00 (Europe/Paris) · blocking breaks through'],
        ['Desktop', '● All notifications', 'on'],
        ['Desktop', '○ A budget is exceeded', 'off'],
        ['muted', 'thread t1', 'muted from its own menu'],
      ],
    )
  })

  it('t flips one kind on one channel, q turns quiet hours off, b flips the breakthrough, u unmutes an item', () => {
    const rows = rulesScreen.rows(view)
    assert.deepStrictEqual(action('t').input(rowOf(rows, 'cell:budgets.exceeded/desktop')), {
      kind: 'budgets.exceeded',
      channel: 'desktop',
      decision: 'enabled',
    })
    assert.deepStrictEqual(action('t').input(rowOf(rows, 'cell:*/desktop')), { kind: '*', channel: 'desktop', decision: 'muted' })
    assert.deepStrictEqual(action('q').input(rowOf(rows, 'quiet')), { quiet: null })
    assert.deepStrictEqual(action('b').input(rowOf(rows, 'quiet')), {
      quiet: { zone: 'Europe/Paris', days: ['saturday', 'sunday'], start: '23:00', end: '09:00', breakthrough: false },
    })
    assert.deepStrictEqual(action('u').input(rowOf(rows, 'muted:thread/t1')), { subject: { kind: 'thread', id: 't1' } })
    assert.isFalse(action('t').appliesTo?.(rowOf(rows, 'quiet')))
    assert.isFalse(action('u').appliesTo?.(rowOf(rows, 'cell:*/desktop')))
  })

  it('q turns quiet hours on as every day, 22:00–08:00, in the zone this terminal is in', () => {
    const rows = rulesScreen.rows({ ...view, quietWindows: [] })
    assert.strictEqual(rowOf(rows, 'quiet').detail, 'off')
    assert.deepStrictEqual(action('q').input(rowOf(rows, 'quiet')), { quiet: quietOn(Intl.DateTimeFormat().resolvedOptions().timeZone) })
    assert.deepStrictEqual(quietOn('America/New_York'), {
      zone: 'America/New_York',
      days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
      start: '22:00',
      end: '08:00',
    })
  })

  it('an installation with the inbox only says how to add an interruption channel instead of an empty section', () => {
    const rows = rulesScreen.rows({ ...view, channels: ['in-app'], rules: [] })
    assert.deepStrictEqual(
      rowOf(rows, 'channels-none').detail,
      'turn on OS notifications (`notre plugins enable notification-os`) in /config, or web push in the web Settings',
    )
  })
})
