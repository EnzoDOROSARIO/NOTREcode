import { describe, expect, it } from '@effect/vitest'
import type { DiscoverEntry, JsonValue } from '@maocode/discover-ui/catalog'
import type { SetupSnapshot } from '@maocode/discover-ui/adapters'
import type { ViewChild, ViewElement } from '@maocode/discover-ui/view'
import type { SetupLogins } from '../src/bridge-client.ts'
import { SetupFlow, type WizardData, type WizardState } from '../src/wizard.ts'

const entry = (id: string, extra: Partial<DiscoverEntry> = {}): DiscoverEntry => ({
  id,
  source: 'builtin',
  description: id + ' does a thing',
  pitch: null,
  readme: null,
  version: '1.0.0',
  enabledByDefault: true,
  permissions: [],
  operations: [],
  settings: [],
  keySettings: [],
  useCases: [],
  screenshots: [],
  recordings: [],
  features: [],
  featuresSource: 'none',
  missing: [],
  ...extra,
})

const entries = [entry('goals'), entry('backlog', { enabledByDefault: false })]

const data = (extra: Partial<WizardData> = {}): WizardData => ({
  entries,
  catalog: SetupFlow.catalogOf(entries),
  snapshot: null,
  catalogMissing: false,
  ...extra,
})

const texts = (node: ViewChild): ReadonlyArray<string> => (typeof node === 'string' ? [node] : (node.children ?? []).flatMap(child => texts(child)))

const actions = (node: ViewChild): ReadonlyArray<string> =>
  typeof node === 'string'
    ? []
    : [...(node.attributes?.['data-action'] === undefined ? [] : [String(node.attributes['data-action'])]), ...(node.children ?? []).flatMap(actions)]

const elements = (node: ViewChild): ReadonlyArray<ViewElement> => (typeof node === 'string' ? [] : [node, ...(node.children ?? []).flatMap(elements)])

/** The Apply button of a page, so a test can read whether a person could press it. */
const applyControl = (node: ViewChild): ViewElement | undefined => elements(node).find(element => element.attributes?.['data-action'] === 'apply')

/** True when that button refuses the click, which is what `disabled` says on the element the painter gets. */
const applyDisabled = (node: ViewChild): boolean => applyControl(node)?.attributes?.disabled !== undefined

/** Every list row as one line, so a test reads a change the way a person does. */
const rows = (node: ViewChild): ReadonlyArray<string> =>
  elements(node)
    .filter(element => element.tag === 'li')
    .map(row => texts(row).join(' '))

/** The JSON dumps a reader can see without opening anything: nothing outside a folded `details` counts. */
const looseJson = (node: ViewChild, folded = false): ReadonlyArray<string> => {
  if (typeof node === 'string') return []
  const inside = folded || node.tag === 'details'
  const here = node.tag === 'pre' && !inside ? [texts(node).join(' ')] : []
  return [...here, ...(node.children ?? []).flatMap(child => looseJson(child, inside))]
}

/** What the bridge says this machine has: one detected Claude login, waiting or already adopted. */
const detected = (pending: number): SetupLogins => ({
  logins: [
    {
      kind: 'claude',
      adoptable: true,
      account: pending === 0 ? 'claude-default' : null,
      hint: 'Adopt it to route Claude Code turns through this login; maocode keeps using its own profile.',
    },
  ],
  pending,
  settled: pending === 0,
  accounts: [],
})

/** One change the bridge reports, as `config.import` words it: the switch a person turned, off then on, live. */
const change = { key: 'advisor.enabled', plugin: 'advisor', scope: 'installation', action: 'set', from: false, to: true, apply: 'live' }

/** The `config.import` answer, previewed (`applied: false`) or reported (`applied: true`). */
const answer = (applied: boolean): JsonValue => ({
  applied,
  mode: 'merge',
  changes: [change],
  unknownPlugins: [],
  missingSecrets: [],
  restartRequired: false,
  hint: applied ? 'Wrote 1 change; a running runtime applies them now.' : 'Nothing was written. 1 change would apply.',
  live: null,
})

describe('the setup flow', () => {
  it('starts at the welcome step and moves to the plugin picker', () => {
    const started = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Start' })
    expect(started.step).toBe('plugins')
    expect(SetupFlow.stepsOf(started).map(step => step.state)).toEqual(['done', 'current', 'todo', 'todo', 'todo'])
  })

  it('flips one built-in without touching the others', () => {
    const state = SetupFlow.reduce(SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Start' }), { _tag: 'Toggle', id: 'backlog', enabled: true })
    expect([...state.switches]).toEqual([['backlog', true]])
    const turns = actions(SetupFlow.render(state, data()))
    expect(turns).toContain('toggle')
  })

  it('turns every off-by-default built-in on, then forgets the overrides', () => {
    const allOn = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'AllOn', entries })
    expect([...allOn.switches]).toEqual([['backlog', true]])
    expect([...SetupFlow.reduce(allOn, { _tag: 'Defaults' }).switches]).toEqual([])
  })

  it('writes only the switches that differ from the defaults', () => {
    const state: WizardState = { ...SetupFlow.initialState(), switches: new Map([['backlog', true]]) }
    const document = SetupFlow.documentFor(SetupFlow.catalogOf(entries), state.switches, '2026-11-28T00:00:00.000Z')
    expect(document.format).toBe('maocode.config')
    expect(document.settings).toEqual([{ key: 'backlog.enabled', scope: 'installation', value: true }])
    expect(document.plugins.builtin).toEqual([{ id: 'backlog', enabled: true, enabledByDefault: false }])
  })

  it('says a missing catalog out loud instead of showing an empty list', () => {
    const shown = texts(SetupFlow.render(SetupFlow.initialState(), data({ catalogMissing: true, entries: [] }))).join(' ')
    expect(shown).toContain('Built-in descriptions are not in this build — mao plugins list shows every built-in')
    // Nothing a reader of this page can type: the build is missing the catalog, not this installation a command.
    expect(shown).not.toContain('node --run')
  })

  it('names the missing catalog on an empty picker instead of a filter that matches nothing', () => {
    const picker = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Start' })
    const shown = texts(SetupFlow.render(picker, data({ entries: [], catalog: SetupFlow.catalogOf([]) }))).join(' ')
    expect(shown).toContain('Built-in descriptions are not in this build — mao plugins list shows every built-in')
    expect(shown).not.toContain('no built-in matches')
  })

  it('reviews the exact commands and keeps a refusal with its next step', () => {
    const reviewed = SetupFlow.reduce(
      { ...SetupFlow.initialState(), switches: new Map([['backlog', true]]) },
      {
        _tag: 'Reviewed',
        preview: { planId: 'plan-1', preview: { changes: 1 } },
      },
    )
    const shown = texts(SetupFlow.render(reviewed, data()))
    expect(shown).toContain('mao config set backlog.enabled true')
    const failed = texts(
      SetupFlow.render(SetupFlow.reduce(reviewed, { _tag: 'Failed', failure: { message: 'the configuration changed', hint: 'review again' } }), data()),
    )
    expect(failed).toContain('the configuration changed')
    expect(failed).toContain('review again')
  })

  it('lists the changes a review found, with the next step the bridge gave and the raw answer folded', () => {
    const reviewed = SetupFlow.reduce(
      { ...SetupFlow.initialState(), switches: new Map([['backlog', true]]) },
      { _tag: 'Reviewed', preview: { planId: 'plan-1', preview: answer(false) } },
    )
    const page = SetupFlow.render(reviewed, data())
    expect(rows(page)).toContain('advisor.enabled: off → on (live)')
    expect(texts(page).join(' ')).toContain('Nothing was written. 1 change would apply.')
    expect(looseJson(page)).toEqual([])
  })

  it('reports an applied change as one row, not as the bridge JSON', () => {
    const applied = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Applied', applied: { applied: answer(true), used: null } })
    const page = SetupFlow.render(applied, data())
    expect(rows(page)).toContain('advisor.enabled: off → on (live)')
    expect(texts(page).join(' ')).toContain('Wrote 1 change; a running runtime applies them now.')
    expect(looseJson(page)).toEqual([])
  })

  it('never offers apply for the plan a previous selection made', () => {
    const reviewed = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Reviewed', preview: { planId: 'plan-1', preview: answer(false) } })
    expect(applyDisabled(SetupFlow.render(reviewed, data()))).toBe(false)
    // The reader steps back to the picker, changes a switch, and comes back to the review: the plan they reviewed then
    // no longer describes what this page would write.
    const returned = SetupFlow.reduce(
      SetupFlow.reduce(
        SetupFlow.reduce(SetupFlow.reduce(SetupFlow.reduce(reviewed, { _tag: 'Back' }), { _tag: 'Back' }), { _tag: 'Toggle', id: 'backlog', enabled: false }),
        { _tag: 'AskKey' },
      ),
      { _tag: 'SkipKey' },
    )
    expect(returned.step).toBe('review')
    expect(returned.preview).toBeNull()
    expect(applyDisabled(SetupFlow.render(returned, data()))).toBe(true)
    // A fresh review of the switches as they are now is what makes Apply pressable again.
    const fresh = SetupFlow.reduce(returned, { _tag: 'Reviewed', preview: { planId: 'plan-2', preview: answer(false) } })
    expect(applyDisabled(SetupFlow.render(fresh, data()))).toBe(false)
  })

  it('drops an already reviewed plan as soon as another review starts', () => {
    const reviewed = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Reviewed', preview: { planId: 'plan-1', preview: { changes: 1 } } })
    const restarted = SetupFlow.reduce(reviewed, { _tag: 'ReviewStarted' })
    expect(restarted.step).toBe('review')
    expect(restarted.preview).toBeNull()
    expect(applyDisabled(SetupFlow.render(restarted, data()))).toBe(true)
  })

  it('offers a detected login as one plain click', () => {
    const onLogins = SetupFlow.reduce(SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Detected', logins: detected(1) }), { _tag: 'SkipKey' })
    expect(texts(SetupFlow.render(onLogins, data()))).toContain('Use this login')
  })

  it('never renders a stored key value, only its reference', () => {
    const saved = SetupFlow.reduce(SetupFlow.initialState(), {
      _tag: 'SecretSaved',
      stored: { alias: 'anthropic', reference: 'secret:ANTHROPIC_API_KEY', store: 'keyring' },
    })
    const shown = texts(SetupFlow.render(saved, data())).join(' ')
    expect(shown).toContain('secret:ANTHROPIC_API_KEY')
    expect(shown).not.toContain('sk-')
  })

  it('shows what the installation sets today when the bridge reported it', () => {
    const snapshot: SetupSnapshot = { diff: { groups: [], count: 0 }, profiles: null }
    const shown = texts(SetupFlow.render(SetupFlow.initialState(), data({ snapshot }))).join(' ')
    expect(shown).toContain('what this installation sets now')
  })

  it('opens the picker on the switches this installation already sets', () => {
    const snapshot: SetupSnapshot = {
      diff: { groups: [{ plugin: 'backlog', settings: [{ key: 'backlog.enabled', value: true }] }], count: 1 },
      profiles: null,
    }
    const seeded = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Seed', switches: SetupFlow.seedSwitches({ entries, snapshot }) })
    expect([...seeded.switches]).toEqual([['backlog', true]])
    // A diff this page cannot read seeds nothing rather than a guess.
    expect([...SetupFlow.seedSwitches({ entries, snapshot: { diff: { settings: [] }, profiles: null } })]).toEqual([])
  })

  it('asks for the alias that names a pasted key', () => {
    const shown = texts(SetupFlow.render(SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'AskKey' }), data())).join(' ')
    expect(shown).toContain('alias: the name config values use for this key')
    expect(shown).not.toContain('alias (optional)')
  })

  it('narrows the picker to the query and says when nothing matches', () => {
    const picker = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Start' })
    const narrowed = SetupFlow.reduce(picker, { _tag: 'Filter', query: 'backlog' })
    expect(actions(SetupFlow.render(narrowed, data())).filter(action => action === 'toggle')).toHaveLength(1)
    const none = SetupFlow.reduce(picker, { _tag: 'Filter', query: 'nothing-here' })
    const shown = texts(SetupFlow.render(none, data())).join(' ')
    expect(shown).toContain('no built-in matches nothing-here')
    expect(actions(SetupFlow.render(none, data())).filter(action => action === 'toggle')).toHaveLength(0)
  })

  it('keeps the plugin detail page on the picker step', () => {
    const picked = SetupFlow.reduce(SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Start' }), { _tag: 'Select', id: 'goals' })
    const onPicker = texts(SetupFlow.render(picked, data())).join(' ')
    expect(onPicker).toContain('back to the plugins')
    const later = SetupFlow.reduce(picked, { _tag: 'AskKey' })
    expect(texts(SetupFlow.render(later, data())).join(' ')).not.toContain('back to the plugins')
  })

  it('offers the logins step only when this machine has a login waiting to be adopted', () => {
    const ids = (state: WizardState) => SetupFlow.stepsOf(state).map(step => step.id)
    expect(ids(SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Detected', logins: detected(1) }))).toContain('accounts')
    // No answer yet, or every login already adopted: no detour through a step with nothing to do.
    expect(ids(SetupFlow.initialState())).not.toContain('accounts')
    expect(ids(SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Detected', logins: detected(0) }))).not.toContain('accounts')
  })

  it('lands on the logins step after the key, and keeps the review one Back away', () => {
    const waiting = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Detected', logins: detected(1) })
    const onLogins = SetupFlow.reduce(waiting, { _tag: 'SkipKey' })
    expect(onLogins.step).toBe('accounts')
    const reviewed = SetupFlow.reduce(onLogins, { _tag: 'Reviewed', preview: { planId: 'plan-1', preview: { changes: 1 } } })
    expect(reviewed.step).toBe('review')
    expect(SetupFlow.reduce(reviewed, { _tag: 'Back' }).step).toBe('accounts')
    // Nothing waiting: the key step goes straight to the review, as it did before this step existed.
    expect(SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'SkipKey' }).step).toBe('review')
  })

  it('lists each detected login with the one click that adopts it, and says when nothing is left', () => {
    const waiting = SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Detected', logins: detected(1) })
    const onLogins = SetupFlow.reduce(waiting, { _tag: 'SkipKey' })
    expect(actions(SetupFlow.render(onLogins, data()))).toContain('adopt')
    expect(texts(SetupFlow.render(onLogins, data())).join(' ')).toContain('1 login is waiting to be adopted')
    // The same step after that click: the row names the account and offers no second adopt.
    const adopted = SetupFlow.reduce(onLogins, { _tag: 'Detected', logins: detected(0) })
    expect(actions(SetupFlow.render(adopted, data())).filter(action => action === 'adopt')).toHaveLength(0)
    expect(texts(SetupFlow.render(adopted, data())).join(' ')).toContain('every login detected here already backs an account')
  })

  it('ends the account picker with the command that writes a provider for a CLI it does not list', () => {
    const onLogins = SetupFlow.reduce(SetupFlow.reduce(SetupFlow.initialState(), { _tag: 'Detected', logins: detected(1) }), { _tag: 'SkipKey' })
    const page = SetupFlow.render(onLogins, data())
    expect(texts(page).join(' ')).toContain("My provider isn't listed")
    expect(texts(page).join(' ')).toContain('mao plugins create my-provider --template provider')
    // A row, not an action: nothing is written from this page, so there is no button to press by mistake.
    expect(actions(page)).not.toContain('create-provider')
  })
})
