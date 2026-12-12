import { assert, describe, it } from '@effect/vitest'
import type { OnboardingStepStatus } from '@notrecode/plugin-manager/contracts'
import { SetupScreens } from '../src/web/views/setup-screens.ts'

/**
 * The full-page setup flow's screens as data: one decision per screen (Raycast's and Linear's first run), each screen
 * one or a few `onboarding.status` steps, so the page walks the steps `notre setup` walks.
 */

const step = (over: Partial<OnboardingStepStatus> & Pick<OnboardingStepStatus, 'plugin' | 'id'>): OnboardingStepStatus => ({
  title: `${over.plugin}/${over.id}`,
  status: 'todo',
  optional: false,
  unattended: 'run',
  hint: '',
  command: null,
  action: null,
  ...over,
})

const steps = [
  step({ plugin: 'harness', id: 'trust', status: 'done' }),
  step({ plugin: 'ai-accounts', id: 'import-dsh', optional: true }),
  step({ plugin: 'ai-accounts', id: 'adopt-logins', optional: true }),
  step({ plugin: 'harness', id: 'model-source' }),
  step({ plugin: 'harness', id: 'approvals' }),
  step({ plugin: 'harness', id: 'network-sandbox', status: 'unavailable' }),
  step({ plugin: 'harness', id: 'model-account', optional: true }),
  step({ plugin: 'harness', id: 'recommended-plugins', optional: true }),
  step({ plugin: 'harness', id: 'first-thread', optional: true }),
  step({ plugin: 'sessions', id: 'import-recent', optional: true }),
  step({ plugin: 'budgets', id: 'cap', status: 'skipped' }),
]

describe('setup screens', () => {
  it('welcome and theme first, then accounts, the blocking steps, the project, approvals, plugins, first thread, done', () => {
    const screens = SetupScreens.of({ complete: false, steps })
    assert.deepStrictEqual(
      screens.map(screen => screen.id),
      ['welcome', 'theme', 'accounts', 'budgets/cap', 'project', 'harness/approvals', 'plugins', 'thread', 'done'],
    )
    // The accounts screen answers the import, the adoption and the model at once, with the Accounts view.
    assert.deepStrictEqual(
      screens[2]?.steps.map(each => each.id),
      ['import-dsh', 'adopt-logins', 'model-source'],
    )
    // An unavailable step and the optional extras get no screen: the card's All steps list keeps them.
    assert.isFalse(
      screens.some(screen => screen.id === 'harness/network-sandbox' || screen.id === 'sessions/import-recent' || screen.id === 'harness/model-account'),
    )
  })

  it('a report that never arrived still walks welcome, theme, accounts, project and done', () => {
    assert.deepStrictEqual(
      SetupScreens.of(null).map(screen => screen.id),
      ['welcome', 'theme', 'accounts', 'project', 'done'],
    )
  })

  it('a screen is done once every step is, skipped once none is left to do, and the address bar picks the screen', () => {
    const screens = SetupScreens.of({ complete: false, steps })
    const byId = (id: string) => screens[SetupScreens.index(screens, id)]
    assert.strictEqual(SetupScreens.status(byId('project')!), 'done')
    assert.strictEqual(SetupScreens.status(byId('accounts')!), 'todo')
    assert.strictEqual(SetupScreens.status(byId('budgets/cap')!), 'skipped')
    assert.strictEqual(SetupScreens.status(byId('theme')!), 'none')
    assert.strictEqual(SetupScreens.index(screens, 'nope'), 0)
    // A place `notre setup` saved names a step: the page opens the screen that asks it (owner round 37, resumable setup).
    assert.strictEqual(screens[SetupScreens.index(screens, 'harness/model-source')]?.id, 'accounts')
    assert.strictEqual(screens[SetupScreens.index(screens, 'harness/first-thread')]?.id, 'thread')
  })
})
