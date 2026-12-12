import { assert, describe, expect, it } from '@effect/vitest'
import { emptyField, type Model, TuiModel } from '../src/app/model.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import type { ScreenSpec } from '../src/app/screens/spec.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'

/**
 * A screen with nothing in it names the next step, and stops offering keys no row can take (quality-p-tui #7, #10, #11):
 * `/goals` on a fresh installation drew `Goals · 0`, the list's hard-coded `nothing yet`, and a footer promising
 * `[p] Pause  [u] Resume  [i] Progress` — keys that read the picked row, of which there is none, so each press left the
 * frame identical. A screen now says what fills it in its spec (`ScreenSpec.empty`), returns no rows for "nothing here"
 * instead of a placeholder row, and the footer keeps only the keys that run without one.
 */

/** A screen opened on the rows its load answered: no row at all, which is what an empty list is. */
const overlay = (id: string): Model['overlay'] => ({
  _tag: 'Screen',
  id,
  index: 0,
  rowKey: null,
  section: 0,
  rows: [],
  confirming: null,
  error: '',
  loading: false,
  query: emptyField,
  filtering: false,
})

/** The frame a ready model draws for one screen at 80×24, through the renderer the runtime uses. */
const frame = (id: string): string =>
  Canvas.toPlainText(view({ ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }), connection: 'ready', overlay: overlay(id) }, darkTheme).screen)

/** The goals screen with nothing to list, as a plugin declares it: one sentence, and `p`, which reads the picked row. */
const goals: ScreenSpec = {
  id: 'goals',
  title: 'Goals',
  slash: 'goals',
  load: { operation: 'goals.list', input: () => ({}) },
  empty: 'no goal yet: /goal <text> sets one',
  rows: () => [],
  actions: [
    {
      key: 'p',
      label: 'Pause',
      operation: 'goals.pause',
      input: row => ({ goal: row.key }),
      confirm: false,
      after: 'reload',
    },
  ],
}

/**
 * The accounts screen with nothing to list: `s` reads the picked account, while `r` re-reads every account and needs no
 * row, so an empty list still offers the key that can run.
 */
const accounts: ScreenSpec = {
  id: 'accounts',
  title: 'Accounts',
  slash: 'accounts',
  load: { operation: 'accounts.list', input: () => ({}) },
  empty: 'no account yet: `notre accounts add <provider>` adds one',
  rows: () => [],
  actions: [
    {
      key: 's',
      label: 'Status',
      operation: 'accounts.status',
      input: row => ({ account: row.key }),
      confirm: false,
      after: 'result',
    },
    {
      key: 'r',
      label: 'Refresh',
      operation: 'accounts.refresh',
      input: () => ({}),
      confirm: false,
      after: 'reload',
    },
  ],
}

describe('a screen whose list is empty', () => {
  it('counts the records it has, says what fills it, and offers no key that reads a row', async () => {
    ScreenRegistry.remember(goals)
    const text = frame('goals')
    assert.include(text, 'Goals · 0', 'the header counts the records the screen holds, not a row that says there are none')
    assert.include(text, 'no goal yet: /goal <text> sets one', 'the empty line is the sentence the screen declares, naming the next step')
    assert.notInclude(text, '[p]', 'a key that reads the picked row is not offered where there is no row to read')
    assert.include(text, '[esc] close', 'the one key that works on an empty list stays')
    await expect(text).toMatchFileSnapshot('./__screens__/screen-empty-next-step-80x24.txt')
  })

  it('keeps the keys that run without a row, and drops the ones that need one', () => {
    ScreenRegistry.remember(accounts)
    const text = frame('accounts')
    assert.include(text, 'Accounts · 0')
    assert.include(text, 'no account yet: `notre accounts add <provider>` adds one')
    assert.include(text, '[r] Refresh  [esc] close', 'a key whose input reads no row still runs on an empty list')
    assert.notInclude(text, '[s]', 'the key that reads the picked account is not offered')
  })
})
