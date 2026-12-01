import { css } from '@maocode/design/css'
import type { SetupApplied, SetupFailure, SetupPreview, SetupSnapshot, StoredSecret } from '@maocode/discover-ui/adapters'
import { type BuilderState, ProfileBuilder } from '@maocode/discover-ui/builder'
import type { SetupLogin, SetupLogins } from './bridge-client.ts'
import type { CatalogData, DiscoverEntry, JsonValue } from '@maocode/discover-ui/catalog'
import { CatalogView, type GuidedStep, type ViewElement } from '@maocode/discover-ui/view'
import { Schema } from 'effect'
import { providerMissingRow } from './steps/provider-missing.ts'

/**
 * The setup flow as one explicit state and one reducer: welcome, pick built-ins, optionally paste a key, review the exact
 * change, apply, finish. Every effect (the bridge) lives in main.ts, so this module is a pure reducer plus the view it
 * produces — the tests drive the whole flow without a browser, a bridge or a network.
 *
 * The logins step is the bridge's `accounts.detect` answer, not a guess: the page lists the official CLIs the kernel
 * found signed in on this machine, and adopting one writes an account only when a person clicks that row. The page itself
 * infers nothing from a directory, and no profile path ever reaches it.
 */

type WizardStep = 'welcome' | 'plugins' | 'key' | 'accounts' | 'review' | 'applied'

export interface WizardState {
  readonly step: WizardStep
  readonly switches: ReadonlyMap<string, boolean>
  /** What the picker's filter narrows the built-ins to; empty shows every one. */
  readonly query: string
  /** The plugin whose detail page is open, when one is. */
  readonly selected: string | null
  /** The CLI logins this machine was found to have: null until the bridge answered, so the step appears from data. */
  readonly logins: SetupLogins | null
  readonly preview: SetupPreview | null
  readonly applied: SetupApplied | null
  readonly stored: StoredSecret | null
  readonly failure: SetupFailure | null
}

const initialState = (switches: ReadonlyMap<string, boolean> = new Map()): WizardState => ({
  step: 'welcome',
  switches,
  query: '',
  selected: null,
  logins: null,
  preview: null,
  applied: null,
  stored: null,
  failure: null,
})

export type WizardAction =
  | { readonly _tag: 'Start' }
  | { readonly _tag: 'Seed'; readonly switches: ReadonlyMap<string, boolean> }
  | { readonly _tag: 'Filter'; readonly query: string }
  | { readonly _tag: 'Toggle'; readonly id: string; readonly enabled: boolean }
  | { readonly _tag: 'AllOn'; readonly entries: ReadonlyArray<DiscoverEntry> }
  | { readonly _tag: 'Defaults' }
  | { readonly _tag: 'AskKey' }
  | { readonly _tag: 'SkipKey' }
  | { readonly _tag: 'Select'; readonly id: string | null }
  | { readonly _tag: 'Detected'; readonly logins: SetupLogins }
  | { readonly _tag: 'ReviewStarted' }
  | { readonly _tag: 'Reviewed'; readonly preview: SetupPreview }
  | { readonly _tag: 'Applied'; readonly applied: SetupApplied }
  | { readonly _tag: 'SecretSaved'; readonly stored: StoredSecret }
  | { readonly _tag: 'Failed'; readonly failure: SetupFailure }
  | { readonly _tag: 'Back' }

/**
 * A change to the switches drops the plan that was reviewed: it described the selection as it was then, and applying it
 * would write something else than what this page now shows.
 */
const withSwitches = (state: WizardState, switches: ReadonlyMap<string, boolean>): WizardState => ({ ...state, switches, preview: null })

/** Detected logins no account uses yet: the one number the logins step exists for. */
const waitingLogins = (state: WizardState): number => state.logins?.pending ?? 0

/** True when this machine has a login waiting to be adopted, or when the reader is on the step that lists them. */
const showsLogins = (state: WizardState): boolean => state.logins !== null && (waitingLogins(state) > 0 || state.step === 'accounts')

/** Where the flow goes after the key: the logins this machine has, when one of them is waiting to be adopted. */
const afterKey = (state: WizardState): WizardStep => (waitingLogins(state) > 0 ? 'accounts' : 'review')

/** The step before this one, for the one Back link: welcome has none. */
const previousOf = (state: WizardState): WizardStep | null => {
  switch (state.step) {
    case 'welcome':
      return null
    case 'plugins':
      return 'welcome'
    case 'key':
      return 'plugins'
    case 'accounts':
      return 'key'
    case 'review':
      return waitingLogins(state) > 0 ? 'accounts' : 'key'
    case 'applied':
      return 'review'
  }
}

const reduce = (state: WizardState, action: WizardAction): WizardState => {
  switch (action._tag) {
    case 'Start':
      return { ...state, step: 'plugins', failure: null }
    case 'Seed':
      // The switches the installation already sets: the picker opens at what is true here, not at a blank slate.
      return withSwitches(state, action.switches)
    case 'Filter':
      return { ...state, query: action.query }
    case 'Toggle':
      return withSwitches(state, new Map([...state.switches, [action.id, action.enabled]]))
    case 'AllOn':
      // Everything that is off by default goes on: the defaults already cover the rest.
      return withSwitches(state, new Map(action.entries.filter(entry => !entry.enabledByDefault).map(entry => [entry.id, true] as const)))
    case 'Defaults':
      return withSwitches(state, new Map())
    case 'AskKey':
      return { ...state, step: 'key', failure: null }
    case 'SkipKey':
      return { ...state, step: afterKey(state), failure: null }
    case 'Select':
      return { ...state, selected: action.id }
    case 'Detected':
      return { ...state, logins: action.logins }
    case 'Reviewed':
      return { ...state, step: 'review', preview: action.preview, failure: null }
    case 'ReviewStarted':
      // The page is asking for a fresh plan: the one it holds is no longer the one Apply would write.
      return { ...state, preview: null, failure: null }
    case 'Applied':
      return { ...state, step: 'applied', applied: action.applied, failure: null }
    case 'SecretSaved':
      return { ...state, step: afterKey(state), stored: action.stored, failure: null }
    case 'Failed':
      return { ...state, failure: action.failure }
    case 'Back': {
      const back = previousOf(state)
      // Leaving the review forgets its plan, also when the reader comes back to a step that has one to ask for again.
      return back === null ? state : { ...state, step: back, preview: null, failure: null }
    }
  }
}

/** The catalog the builder edits: the projection's entries, with only the fields a switch needs. */
const catalogOf = (entries: ReadonlyArray<DiscoverEntry>): CatalogData => ({
  plugins: entries.map(entry => ({
    id: entry.id,
    description: entry.description ?? entry.pitch ?? '',
    version: entry.version,
    enabledByDefault: entry.enabledByDefault,
    permissions: entry.permissions,
    settings: [],
  })),
  presets: [],
})

/** The installation document the bridge reviews: the switches that differ from the defaults, and nothing else. */
const documentFor = (catalog: CatalogData, switches: ReadonlyMap<string, boolean>, exportedAt: string) =>
  ProfileBuilder.exportDocument({ catalog, state: { switches, values: new Map() }, exportedAt })

/** One `config.diff` row the picker cares about: the setting's key and the value this installation gives it. */
const DiffRow = Schema.Struct({ key: Schema.String, value: Schema.Json })
const DiffGroups = Schema.Struct({ groups: Schema.Array(Schema.Struct({ plugin: Schema.String, settings: Schema.Array(DiffRow) })) })

/** One change a `config.import` answer reports: what a review previews, and what an apply says it wrote. */
const Change = Schema.Struct({
  key: Schema.String,
  action: Schema.Literals(['set', 'unset', 'unchanged']),
  from: Schema.NullOr(Schema.Json),
  to: Schema.NullOr(Schema.Json),
  apply: Schema.Literals(['live', 'reconnect', 'restart']),
})

/** The part of that answer a person reads: the changes and the bridge's own next step. The rest stays folded. */
const Answer = Schema.Struct({ changes: Schema.Array(Change), hint: Schema.String })

/** How a value reads in one line: a switch as on or off, a value as itself, an absent one as the absence it is. */
const shownValue = (value: JsonValue): string => {
  if (value === null || value === undefined) return 'not set'
  if (typeof value === 'boolean') return value ? 'on' : 'off'
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

/** One change as a row a reader can act on: `advisor.enabled: off → on (live)`. */
const changeRow = (change: typeof Change.Type): string =>
  change.key + ': ' + shownValue(change.from) + ' → ' + shownValue(change.to) + ' (' + change.apply + ')'

/**
 * The changes an answer reports, or null when this page cannot read it. A null answer falls back to what the page itself
 * asked for, never to a JSON dump a reader would have to decode.
 */
const answerOf = (value: JsonValue): typeof Answer.Type | null => {
  const decoded = Schema.decodeUnknownOption(Answer)(value)
  return decoded._tag === 'None' ? null : decoded.value
}

/** The rows for a change list: the ones that differ, said in a person's words. */
const changeRows = (changes: ReadonlyArray<typeof Change.Type>): ReadonlyArray<string> => changes.filter(change => change.action !== 'unchanged').map(changeRow)

/** The raw answer the bridge sent, folded: a reader who needs the exact JSON opens it, everyone else never sees it. */
const rawAnswer = (summary: string, value: JsonValue): ViewElement =>
  CatalogView.el('details', { className: styles.panel }, [CatalogView.el('summary', { className: styles.note }, [summary]), json(value)])

/** One line per change, as a list: an ordered list of what happens in order, never a wall of settings. */
const rowsList = (rows: ReadonlyArray<string>): ViewElement =>
  CatalogView.el(
    'ol',
    { className: styles.changes },
    rows.map(row => CatalogView.el('li', { children: [row] })),
  )

/**
 * The switches this installation already sets, read from the bridge's `config.diff` answer: the picker opens where the
 * installation is instead of at the defaults, so a reload or a second pass resumes from the real state. A diff the page
 * cannot read seeds nothing — the defaults, said as defaults, rather than a guess.
 */
const seedSwitches = (options: { readonly entries: ReadonlyArray<DiscoverEntry>; readonly snapshot: SetupSnapshot | null }): ReadonlyMap<string, boolean> => {
  if (options.snapshot === null) return new Map()
  const diff = Schema.decodeUnknownOption(DiffGroups)(options.snapshot.diff)
  if (diff._tag === 'None') return new Map()
  const settings = diff.value.groups.flatMap(group => group.settings)
  return ProfileBuilder.stateFromSettings(catalogOf(options.entries), settings).switches
}

const builderState = (state: WizardState): BuilderState => ({ switches: state.switches, values: new Map() })

/**
 * The setup flow as the reader sees it, with the optional key named as optional and the logins step present only when
 * this machine has one: a step nobody can use is not a step, it is a detour the flow would make everyone walk.
 */
const stepsOf = (state: WizardState): ReadonlyArray<GuidedStep> => {
  const order: ReadonlyArray<{ readonly id: WizardStep; readonly title: string; readonly detail: string }> = [
    { id: 'welcome', title: 'What this page does', detail: 'it changes this installation, only from this machine' },
    { id: 'plugins', title: 'Built-in plugins', detail: 'pick what is on; anything unnamed keeps its default' },
    { id: 'key', title: 'A key, if you have one', detail: 'optional: pasted here, stored by the local secret store' },
    { id: 'accounts', title: 'Logins already here', detail: 'official CLIs signed in on this machine: adopt one, or leave it' },
    { id: 'review', title: 'Review and apply', detail: 'the exact differences, then one apply' },
    { id: 'applied', title: 'Done', detail: 'the bridge stops when you finish' },
  ]
  const shown = order.filter(step => step.id !== 'accounts' || showsLogins(state))
  const index = shown.findIndex(step => step.id === state.step)
  return shown.map((step, position) => ({
    id: step.id,
    title: step.title,
    detail: step.detail,
    state: position < index ? 'done' : position === index ? 'current' : 'todo',
  }))
}

/**
 * What the page says when the build carried no generated catalog. A person reading the setup page cannot build it, so
 * the line names the one thing that does answer the question here and now: the CLI's own list.
 */
const missingCatalog = 'Built-in descriptions are not in this build — mao plugins list shows every built-in'

const welcomePanel = (data: WizardData): ViewElement =>
  CatalogView.el('section', { className: styles.panel, attributes: { 'aria-label': 'what this page does' } }, [
    CatalogView.el('p', { className: styles.note }, [
      'This page runs on your machine, served by the maocode binary you started. It reads what this installation ' +
        'sets today, lets you paste a key into the local secret store, and applies the exact change you review.',
    ]),
    CatalogView.el('p', { className: styles.note }, ['It never contacts a hosted service, and no key is ever shown back to you.']),
    ...(data.catalogMissing ? [CatalogView.notice({ tone: 'info', message: missingCatalog })] : []),
    ...(data.snapshot === null
      ? []
      : [
          CatalogView.el('details', { className: styles.panel }, [
            CatalogView.el('summary', { className: styles.note }, ['what this installation sets now']),
            json(data.snapshot.diff),
          ]),
        ]),
    CatalogView.el('div', { className: styles.controls }, [button({ 'data-action': 'start' }, 'start', true)]),
  ])

/** Which panel a step shows: one branch per step, so no panel can be reached twice. */
const panelOf = (state: WizardState, data: WizardData): ViewElement => {
  if (state.step === 'welcome') return welcomePanel(data)
  if (state.step === 'plugins') return pluginPanel(state, data.entries)
  if (state.step === 'key') return keyPanel(state)
  if (state.step === 'accounts') return loginsPanel(state)
  if (state.step === 'review') return reviewPanel(state, data.catalog)
  return appliedPanel(state)
}

const styles = {
  page: css.class({ display: 'flex', flexDirection: 'column', gap: 3, maxWidth: '100%' }),
  head: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  title: css.class({ fontSize: 'xl', fontWeight: 'semibold', margin: 0, color: 'fg', letterSpacing: 'display' }),
  note: css.class({ color: 'fg-muted', fontSize: 'sm', margin: 0 }),
  panel: css.class({ display: 'flex', flexDirection: 'column', gap: 2, paddingBlock: 2, paddingInline: 2, borderRadius: 'lg', backgroundColor: 'bg-muted' }),
  row: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }),
  controls: css.class({ display: 'flex', gap: 1.5, flexWrap: 'wrap' }),
  label: css.class({ color: 'accent', textDecorationLine: 'underline', minHeight: '44px', display: 'inline-flex', alignItems: 'center', fontSize: 'sm' }),
  button: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '44px',
    minWidth: '44px',
    paddingInline: 2,
    borderRadius: 'md',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    backgroundColor: 'bg-raised',
    color: 'fg',
    fontSize: 'sm',
    fontWeight: 'medium',
  }),
  primary: css.class({ backgroundColor: 'accent', color: 'accent-fg', borderColor: 'accent' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg' }),
  input: css.class({
    minHeight: '44px',
    paddingInline: 1.5,
    borderRadius: 'md',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    backgroundColor: 'bg-raised',
    color: 'fg',
    fontSize: 'md',
    width: '100%',
  }),
  changes: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, paddingInlineStart: '1.5rem', fontSize: 'sm', color: 'fg' }),
  json: css.class({
    margin: 0,
    paddingBlock: 1.5,
    paddingInline: 1.5,
    borderRadius: 'md',
    backgroundColor: 'bg-code',
    color: 'fg',
    fontSize: 'xs',
    overflowX: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  }),
}

const button = (attributes: Readonly<Record<string, string>>, label: string, primary = false): ViewElement =>
  CatalogView.el('button', {
    className: primary ? styles.button + ' ' + styles.primary : styles.button,
    attributes: { type: 'button', ...attributes },
    children: [label],
  })

const json = (value: JsonValue): ViewElement => CatalogView.el('pre', { className: styles.json }, [JSON.stringify(value, null, 2)])

/**
 * What the picker's filter matches: a built-in's id or its one-line description. An unknown word narrows to nothing,
 * which the panel says out loud instead of showing an empty list.
 */
const matches = (entry: DiscoverEntry, query: string) => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return entry.id.includes(needle) || (entry.description ?? '').toLowerCase().includes(needle)
}

/**
 * What the picker says when it lists nothing: a build with no catalog, a filter that matches nothing, or nothing at
 * all. Each names its own next step, so a reader never reads "clear the filter" over a filter they never typed in.
 */
const emptyPicker = (entries: ReadonlyArray<DiscoverEntry>, query: string): ViewElement => {
  if (entries.length === 0) return CatalogView.notice({ tone: 'info', message: missingCatalog })
  const needle = query.trim()
  if (needle === '') return CatalogView.notice({ tone: 'info', message: 'this installation lists no built-in plugins' })
  return CatalogView.notice({ tone: 'info', message: 'no built-in matches ' + needle, hint: 'Clear the filter to see every built-in again.' })
}

/** The plugin picker: a filter, one switch per matching built-in with its title, then the catalog cards, folded. */
const pluginPanel = (state: WizardState, entries: ReadonlyArray<DiscoverEntry>): ViewElement => {
  const shown = entries.filter(entry => matches(entry, state.query))
  const toggles = shown.map(entry => {
    const on = state.switches.get(entry.id) ?? entry.enabledByDefault
    return CatalogView.el('div', { className: styles.row, attributes: { 'data-plugin': entry.id } }, [
      CatalogView.el('a', { className: styles.label, attributes: { href: '#plugin-' + entry.id }, children: [entry.description ?? entry.id] }),
      button(
        { 'data-action': 'toggle', 'data-plugin': entry.id, 'data-enabled': on ? 'false' : 'true', 'aria-pressed': on ? 'true' : 'false' },
        on ? 'turn off' : 'turn on',
      ),
    ])
  })
  // The switches come first: seventy-odd catalog cards below must never stand between a reader and 'continue'.
  return CatalogView.el('section', { className: styles.panel, attributes: { 'aria-label': 'built-in plugins' } }, [
    CatalogView.el('div', { className: styles.controls }, [
      button({ 'data-action': 'all-on' }, 'turn every built-in on'),
      button({ 'data-action': 'defaults' }, 'back to the defaults'),
      button({ 'data-action': 'to-key' }, 'continue', true),
    ]),
    CatalogView.el('label', { className: styles.field, attributes: { for: 'plugin-filter' } }, [
      CatalogView.el('span', { children: ['find a built-in'] }),
      CatalogView.el('input', {
        className: styles.input,
        attributes: {
          id: 'plugin-filter',
          type: 'search',
          autocomplete: 'off',
          spellcheck: 'false',
          placeholder: 'name or what it does',
          value: state.query,
          'data-field': 'plugin-filter',
        },
      }),
    ]),
    toggles.length === 0 ? emptyPicker(entries, state.query) : CatalogView.el('div', { className: styles.changes }, toggles),
    // The cards are reference material, folded: seventy-eight of them would bury the picker a phone reader scrolls.
    CatalogView.el('details', { className: styles.panel }, [
      CatalogView.el('summary', { className: styles.note }, ['what each built-in is']),
      CatalogView.list(entries, { hrefFor: id => '#plugin-' + id }),
    ]),
  ])
}

const keyPanel = (state: WizardState): ViewElement =>
  CatalogView.el('section', { className: styles.panel, attributes: { 'aria-label': 'a key you paste' } }, [
    CatalogView.el('p', { className: styles.note }, [
      'A key you paste is stored by the local secret store and never shown again: this page never reads one back. ' +
        'The value stays in this tab until it is stored.',
    ]),
    CatalogView.el('label', { className: styles.field, attributes: { for: 'secret-value' } }, [
      CatalogView.el('span', { children: ['key'] }),
      CatalogView.el('input', {
        className: styles.input,
        attributes: { id: 'secret-value', type: 'password', autocomplete: 'off', spellcheck: 'false', 'data-field': 'secret-value' },
      }),
    ]),
    CatalogView.el('label', { className: styles.field, attributes: { for: 'secret-alias' } }, [
      CatalogView.el('span', { children: ['alias: the name config values use for this key'] }),
      CatalogView.el('input', {
        className: styles.input,
        attributes: { id: 'secret-alias', autocomplete: 'off', required: 'true', 'data-field': 'secret-alias' },
      }),
    ]),
    ...(state.stored === null ? [] : [CatalogView.notice({ tone: 'info', message: 'stored ' + state.stored.alias, hint: state.stored.reference })]),
    CatalogView.el('div', { className: styles.controls }, [
      button({ 'data-action': 'save-secret' }, 'store the key', true),
      button({ 'data-action': 'skip-key' }, 'skip'),
    ]),
  ])

/** One detected login: which CLI it is, the kernel's own hint, and the click that adopts it when it can be adopted. */
const loginRow = (login: SetupLogin): ViewElement =>
  CatalogView.el('div', { className: styles.field, attributes: { 'data-login': login.kind } }, [
    CatalogView.el('div', { className: styles.field }, [
      CatalogView.el('span', { children: [login.kind] }),
      CatalogView.el('span', { className: styles.note, children: [login.hint] }),
    ]),
    ...(login.adoptable && login.account === null
      ? [CatalogView.el('div', { className: styles.controls }, [button({ 'data-action': 'adopt', 'data-login': login.kind }, 'Use this login')])]
      : []),
  ])

/**
 * The logins step: the official CLIs the kernel found signed in on this machine, one row each, adopted one click at a
 * time. Reading this list writes nothing, so Continue is offered whatever the reader decides.
 */
const loginsPanel = (state: WizardState): ViewElement => {
  const waiting = waitingLogins(state)
  return CatalogView.el('section', { className: styles.panel, attributes: { 'aria-label': 'logins already on this machine' } }, [
    CatalogView.el('p', { className: styles.note }, [
      'These official CLIs are already signed in on this machine. Adopting one runs the CLI as it is: maocode keeps its ' +
        'own profile, never reads its tokens and never deletes it.',
    ]),
    waiting === 0
      ? CatalogView.notice({
          tone: 'info',
          message: 'every login detected here already backs an account',
          hint: 'Continue to the review, or sign in to another CLI and reload this page.',
        })
      : CatalogView.el('p', { className: styles.note }, [waiting === 1 ? '1 login is waiting to be adopted' : waiting + ' logins are waiting to be adopted']),
    CatalogView.el('div', { className: styles.changes }, (state.logins?.logins ?? []).map(loginRow)),
    providerMissingRow(),
    // The picker ends by naming the way out when the CLI a reader wants is not among the detected ones: a provider is a
    // plugin, and the row names the command that writes one instead of a form this page cannot fill.
    CatalogView.el('div', { className: styles.controls }, [button({ 'data-action': 'review' }, 'continue', true), button({ 'data-action': 'back' }, 'back')]),
  ])
}

/** Apply is offered once there is a reviewed plan; before that it says why it cannot be pressed. */
const applyButton = (reviewed: boolean): ViewElement =>
  reviewed ? button({ 'data-action': 'apply' }, 'apply', true) : button({ 'data-action': 'apply', disabled: 'true' }, 'apply', true)

const reviewPanel = (state: WizardState, catalog: CatalogData): ViewElement => {
  const answer = state.preview === null ? null : answerOf(state.preview.preview)
  const commands = ProfileBuilder.setCommands(catalog, builderState(state))
  // Before the bridge is asked, the rows are what this page will set; after, they are what the bridge says it will write.
  const rows = answer === null ? commands : changeRows(answer.changes)
  return CatalogView.el('section', { className: styles.panel, attributes: { 'aria-label': 'review the change' } }, [
    CatalogView.el('p', { className: styles.note }, ['These are the exact settings that change; nothing is removed and no secret is written here.']),
    rows.length === 0 ? CatalogView.el('p', { className: styles.note }, ['nothing differs from the defaults: applying this changes nothing']) : rowsList(rows),
    ...(state.stored === null ? [] : [CatalogView.el('p', { className: styles.note }, ['the key you stored: ' + state.stored.reference])]),
    ...(answer === null ? [] : [CatalogView.el('p', { className: styles.note }, [answer.hint])]),
    ...(state.preview === null ? [] : [rawAnswer('what the bridge answered', state.preview.preview)]),
    CatalogView.el('div', { className: styles.controls }, [
      button({ 'data-action': 'review' }, 'review the exact change'),
      applyButton(state.preview !== null),
      button({ 'data-action': 'back' }, 'back'),
    ]),
  ])
}

const appliedPanel = (state: WizardState): ViewElement => {
  const answer = state.applied === null ? null : answerOf(state.applied.applied)
  return CatalogView.el('section', { className: styles.panel, attributes: { 'aria-label': 'applied' } }, [
    CatalogView.el('p', { className: styles.note }, [
      'Applied. The config operation is the same one mao config import runs, and every later edit still works.',
    ]),
    ...(answer === null
      ? []
      : [...(answer.changes.length === 0 ? [] : [rowsList(changeRows(answer.changes))]), CatalogView.el('p', { className: styles.note }, [answer.hint])]),
    CatalogView.el('p', { className: styles.note }, [
      'Next: run mao serve for the web UI, or mao chat in a terminal. Finish stops this bridge and closes the session.',
    ]),
    ...(state.applied === null ? [] : [rawAnswer('what the bridge answered', state.applied)]),
    CatalogView.el('div', { className: styles.controls }, [
      button({ 'data-action': 'finish' }, 'finish and stop the bridge', true),
      button({ 'data-action': 'back' }, 'back to the review'),
    ]),
  ])
}

export interface WizardData {
  readonly entries: ReadonlyArray<DiscoverEntry>
  readonly catalog: CatalogData
  readonly snapshot: SetupSnapshot | null
  /** True when the build found no generated catalog: the page says so and names the command, never an empty list. */
  readonly catalogMissing: boolean
}

/** The whole page for one state: steps, the current panel, and whatever the last call refused. */
const render = (state: WizardState, data: WizardData): ViewElement => {
  const panel = panelOf(state, data)
  return CatalogView.el('div', { className: styles.page }, [
    CatalogView.el('header', { className: styles.head }, [
      CatalogView.el('h1', { className: styles.title }, ['maocode setup']),
      CatalogView.el('p', { className: styles.note }, ['local only: 127.0.0.1, one browser tab, one session']),
    ]),
    CatalogView.guidedSteps(stepsOf(state)),
    ...(state.failure === null ? [] : [CatalogView.notice({ tone: 'error', message: state.failure.message, hint: state.failure.hint })]),
    panel,
    // The detail page belongs to the picker: on any later step it would push the panel a reader needs off the screen.
    ...(state.selected === null || state.step !== 'plugins'
      ? []
      : [CatalogView.detail(data.entries.find(entry => entry.id === state.selected) ?? data.entries[0] ?? emptyEntry, { backHref: '#plugins' })]),
  ])
}

/** The entry a link to an unknown id falls back to: a detail page that says the catalog does not know it. */
const emptyEntry: DiscoverEntry = {
  id: 'unknown',
  source: 'builtin',
  description: null,
  pitch: null,
  readme: null,
  version: null,
  enabledByDefault: false,
  permissions: [],
  operations: [],
  settings: [],
  keySettings: [],
  useCases: [],
  screenshots: [],
  recordings: [],
  features: [],
  featuresSource: 'none',
  missing: ['catalog-page'],
}

/**
 * The setup flow as one namespace: the initial state, the reducer, the document it writes, the steps it shows and the
 * page it renders. main.ts owns the effects; this module owns what the reader sees between them.
 */
export class SetupFlow {
  static readonly initialState = initialState
  static readonly reduce = reduce
  static readonly catalogOf = catalogOf
  static readonly documentFor = documentFor
  static readonly seedSwitches = seedSwitches
  static readonly stepsOf = stepsOf
  static readonly render = render
}
