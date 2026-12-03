import type { CatalogData, CatalogPlugin, CatalogSetting } from './catalog.ts'
import { type BuilderState, type JsonValue, ProfileBuilder } from './profile-builder.ts'

/** What `docs:build` writes to docs/site/src/generated/builder-data.json for this page. */
export interface BuilderData {
  readonly catalog: CatalogData
  readonly entries: Readonly<Record<string, { readonly pitch: string; readonly keySettings: Readonly<Record<string, string>> }>>
}

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: { readonly className?: string; readonly text?: string; readonly attributes?: Readonly<Record<string, string | undefined>> } = {},
  children: ReadonlyArray<Node> = [],
) => {
  const node = document.createElement(tag)
  if (options.className !== undefined) node.className = options.className
  if (options.text !== undefined) node.textContent = options.text
  // An attribute a caller leaves `undefined` is an attribute it does not set.
  for (const [name, value] of Object.entries(options.attributes ?? {})) if (value !== undefined) node.setAttribute(name, value)
  node.append(...children)
  return node
}

const show = (value: JsonValue) => (value === null ? 'plugin default' : JSON.stringify(value))

/**
 * The "build your profile" page: toggle built-ins, edit their key settings, and read the result as a `mao config
 * import` string, a profile file and `mao config set` lines. Everything runs in the browser; the URL fragment keeps
 * the state, so a configuration is a link.
 */
export const mountBuilder = (root: HTMLElement, data: BuilderData) => {
  const catalog = data.catalog
  // `mao setup --web` opens this page with its one-use bootstrap in the fragment: keep it for the exchange, then drop it
  // from the address bar, because the fragment never leaves the browser and a capability does not belong in history.
  const bootstrap = /^#([0-9a-f]{48})$/u.exec(location.hash)?.[1]
  if (bootstrap !== undefined) history.replaceState(null, '', location.pathname)
  let state: BuilderState = ProfileBuilder.stateFromHash(catalog, location.hash)
  let renderToken = 0

  const setState = (next: BuilderState) => {
    state = next
    history.replaceState(null, '', `${location.pathname}${ProfileBuilder.stateToHash(state) === '' ? '' : `#${ProfileBuilder.stateToHash(state)}`}`)
    refresh()
  }
  const setSwitch = (plugin: CatalogPlugin, enabled: boolean) => {
    const switches = new Map(state.switches)
    if (enabled === plugin.enabledByDefault) switches.delete(plugin.id)
    else switches.set(plugin.id, enabled)
    setState({ ...state, switches })
  }
  const setValue = (setting: CatalogSetting, value: JsonValue | undefined) => {
    const values = new Map(state.values)
    if (value === undefined) values.delete(setting.key)
    else values.set(setting.key, value)
    setState({ ...state, values })
  }

  const settingRow = (setting: CatalogSetting, explanation: string | undefined) => {
    const id = `setting-${setting.key}`
    const error = element('p', { className: 'mao-error', attributes: { 'aria-live': 'polite' } })
    const current = state.values.get(setting.key) ?? setting.default
    const control = setting.control
    const commit = (value: JsonValue | undefined) => {
      const problem = value === undefined ? undefined : ProfileBuilder.invalidValue(setting, value)
      error.textContent = problem === undefined ? '' : `${setting.key} ${problem}`
      if (problem === undefined) setValue(setting, value)
    }
    let input: HTMLElement
    if (control._tag === 'Boolean') {
      const box = element('input', { attributes: { type: 'checkbox', id } })
      box.checked = current === true
      box.addEventListener('change', () => commit(box.checked))
      input = box
    } else if (control._tag === 'Choice') {
      const select = element('select', { attributes: { id } }, [
        element('option', { text: `default (${show(setting.default)})`, attributes: { value: '' } }),
        ...control.choices.map(choice => element('option', { text: choice, attributes: { value: choice } })),
      ])
      select.value = typeof current === 'string' && current !== setting.default ? current : ''
      select.addEventListener('change', () => commit(select.value === '' ? undefined : select.value))
      input = select
    } else {
      const field = element('input', {
        attributes: {
          id,
          type: control._tag === 'Number' ? 'number' : 'text',
          placeholder: setting.default === null ? 'default' : JSON.stringify(setting.default),
          min: control._tag === 'Number' && control.minimum !== null ? String(control.minimum) : undefined,
          max: control._tag === 'Number' && control.maximum !== null ? String(control.maximum) : undefined,
        },
      })
      const value = state.values.get(setting.key)
      field.value = value === undefined || value === null ? '' : String(value)
      field.addEventListener('change', () => commit(field.value === '' ? undefined : control._tag === 'Number' ? Number(field.value) : field.value))
      input = field
    }
    return element('div', { className: 'mao-setting', attributes: { 'data-setting': setting.key } }, [
      element('label', { attributes: { for: id } }, [element('code', { text: setting.key })]),
      input,
      element('p', { className: 'mao-explain', text: explanation ?? setting.description }),
      element('p', { className: 'mao-meta', text: `default ${show(setting.default)} · applies ${setting.apply}` }),
      error,
    ])
  }

  const pluginCard = (plugin: CatalogPlugin) => {
    const entry = data.entries[plugin.id]
    const keyed = entry?.keySettings ?? {}
    const settings = ProfileBuilder.editableSettings(plugin)
    const key = settings.filter(setting => keyed[setting.key] !== undefined)
    const more = settings.filter(setting => keyed[setting.key] === undefined)
    const toggle = element('input', { attributes: { type: 'checkbox', id: `plugin-${plugin.id}`, 'data-toggle': plugin.id } })
    toggle.checked = ProfileBuilder.isEnabled(plugin, state)
    toggle.addEventListener('change', () => setSwitch(plugin, toggle.checked))
    const changed = settings.some(setting => state.values.has(setting.key))
    const body = element('details', { className: 'mao-settings', attributes: changed ? { open: '' } : {} }, [
      element('summary', { text: `Settings (${settings.length})` }),
      ...key.map(setting => settingRow(setting, keyed[setting.key])),
      ...more.map(setting => settingRow(setting, undefined)),
    ])
    body.hidden = !toggle.checked
    return element(
      'article',
      {
        className: 'mao-plugin',
        attributes: { 'data-plugin': plugin.id, 'data-search': `${plugin.id} ${plugin.description} ${entry?.pitch ?? ''}`.toLowerCase() },
      },
      [
        element('div', { className: 'mao-plugin-head' }, [
          toggle,
          element('label', { attributes: { for: `plugin-${plugin.id}` } }, [element('strong', { text: plugin.id })]),
          element('span', { className: `mao-badge ${plugin.enabledByDefault ? 'on' : 'off'}`, text: plugin.enabledByDefault ? 'default on' : 'default off' }),
          element('a', { text: 'details', attributes: { href: `/catalog/${plugin.id}/` } }),
        ]),
        element('p', { className: 'mao-explain', text: entry?.pitch ?? plugin.description }),
        ...(settings.length === 0 ? [] : [body]),
      ],
    )
  }

  const copyBlock = (options: { readonly name: string; readonly title: string; readonly text: string; readonly help: string }) => {
    const pre = element('pre', { attributes: { 'data-output': options.name } }, [element('code', { text: options.text })])
    const button = element('button', { text: 'Copy', attributes: { type: 'button' } })
    button.addEventListener('click', () => {
      void navigator.clipboard?.writeText(options.text).then(() => {
        button.textContent = 'Copied'
      })
    })
    return element('section', { className: 'mao-output' }, [
      element('div', { className: 'mao-output-head' }, [element('h3', { text: options.title }), button]),
      element('p', { className: 'mao-explain', text: options.help }),
      pre,
    ])
  }

  const search = element('input', { attributes: { type: 'search', placeholder: 'Filter plugins', 'aria-label': 'Filter plugins' } })
  const preset = element('select', { attributes: { 'aria-label': 'Start from', 'data-preset': '' } }, [
    element('option', { text: 'Start from: defaults', attributes: { value: 'defaults' } }),
    ...catalog.presets
      .filter(each => each.enables.length + each.disables.length > 0)
      .map(each => element('option', { text: `Start from: ${each.name} profile`, attributes: { value: `preset:${each.name}`, title: each.description } })),
    element('option', { text: 'Start from: everything on', attributes: { value: 'everything' } }),
  ])
  let current: BuilderState | undefined
  const summary = element('a', { className: 'mao-summary', attributes: { href: '#mao-result', 'data-output': 'summary' } })
  const nameInput = element('input', { attributes: { type: 'text', value: 'my-setup', 'aria-label': 'Profile name', id: 'profile-name' } })
  const list = element('div', { className: 'mao-plugins' })
  const output = element('div', { className: 'mao-outputs', attributes: { 'aria-live': 'polite' } })

  const renderList = () => list.replaceChildren(...catalog.plugins.map(pluginCard))
  const filter = () => {
    const words = search.value
      .toLowerCase()
      .split(/\s+/u)
      .filter(word => word !== '')
    for (const card of list.querySelectorAll<HTMLElement>('[data-plugin]')) card.hidden = !words.every(word => (card.dataset['search'] ?? '').includes(word))
  }

  const renderOutput = async () => {
    const token = ++renderToken
    const list = ProfileBuilder.changes(catalog, state)
    const name = ProfileBuilder.profileNamePattern.test(nameInput.value) ? nameInput.value : 'my-setup'
    const profile = ProfileBuilder.profileFile({ catalog, state, name, description: 'Built with the maocode docs profile builder.' })
    const [share, profileShare] = await Promise.all([
      ProfileBuilder.shareString('mao1.', ProfileBuilder.exportDocument({ catalog, state, exportedAt: new Date().toISOString() })),
      ProfileBuilder.shareString('maoprofile1.', profile),
    ])
    if (token !== renderToken) return
    summary.textContent = list.length === 0 ? 'Defaults: nothing to apply' : `${list.length} change${list.length === 1 ? '' : 's'} · see the result`
    if (list.length === 0) {
      output.replaceChildren(
        element('p', {
          className: 'mao-empty',
          attributes: { 'data-output': 'empty' },
          text: 'These are the defaults: a fresh installation already runs this. Toggle a plugin or change a setting.',
        }),
      )
      return
    }
    const diff = element(
      'ul',
      { className: 'mao-diff', attributes: { 'data-output': 'diff' } },
      list.map(change =>
        change._tag === 'Switch'
          ? element('li', {
              className: change.enabled ? 'add' : 'remove',
              text: `${change.enabled ? '+' : '−'} ${change.plugin} ${change.enabled ? 'on' : 'off'} (default ${change.enabled ? 'off' : 'on'})`,
            })
          : element('li', { className: 'change', text: `~ ${change.key}: ${show(change.from)} → ${JSON.stringify(change.to)}` }),
      ),
    )
    output.replaceChildren(
      element('section', { className: 'mao-output' }, [
        element('h3', { text: `${list.length} change${list.length === 1 ? '' : 's'} from the defaults` }),
        diff,
      ]),
      copyBlock({
        name: 'share',
        title: 'Import string',
        text: `mao config import '${share}'`,
        help: 'Paste it in a terminal: it previews the changes. Add --apply --yes to write them to your installation config.',
      }),
      copyBlock({
        name: 'profile-share',
        title: `Profile ${name}`,
        text: `mao profiles import '${profileShare}'`,
        help: `Saves it as a named profile you switch to with mao --profile ${name} or mao profiles use ${name}. It previews first; add --apply --confirm to save it.`,
      }),
      copyBlock({
        name: 'profile',
        title: `Profile file .maocode/profiles/${name}.json`,
        text: `${JSON.stringify(profile, null, 2)}\n`,
        help: 'Commit it in a project (.maocode/profiles/) so each collaborator picks theirs, or keep it in ~/.maocode/profiles/.',
      }),
      copyBlock({
        name: 'commands',
        title: 'One setting at a time',
        text: `${ProfileBuilder.setCommands(catalog, state).join('\n')}\n`,
        help: 'The same changes as mao config set lines.',
      }),
    )
  }

  const setup =
    bootstrap === undefined
      ? undefined
      : setupPanel({
          bootstrap,
          catalog,
          state: () => state,
          name: () => (ProfileBuilder.profileNamePattern.test(nameInput.value) ? nameInput.value : 'my-setup'),
        })
  if (setup !== undefined)
    void setup.check().then(found => {
      if (found === undefined) return
      current = found
      preset.prepend(element('option', { text: 'Start from: this installation', attributes: { value: 'current' } }))
      preset.value = 'current'
      if (state.switches.size === 0 && state.values.size === 0) {
        setState(found)
        renderList()
        filter()
      }
    })

  const refresh = () => {
    setup?.invalidate()
    for (const card of list.querySelectorAll<HTMLElement>('[data-plugin]')) {
      const plugin = catalog.plugins.find(each => each.id === card.dataset['plugin'])
      const settings = card.querySelector<HTMLElement>('.mao-settings')
      if (plugin !== undefined && settings !== null) settings.hidden = !ProfileBuilder.isEnabled(plugin, state)
    }
    void renderOutput()
  }

  search.addEventListener('input', filter)
  nameInput.addEventListener('input', () => void renderOutput())
  const presetOf = (value: string): BuilderState => {
    if (value === 'everything') return ProfileBuilder.everythingOn(catalog)
    if (value === 'current' && current !== undefined) return current
    const named = catalog.presets.find(each => `preset:${each.name}` === value)
    return named === undefined ? ProfileBuilder.emptyState : ProfileBuilder.presetState(catalog, named)
  }
  preset.addEventListener('change', () => {
    setState(presetOf(preset.value))
    renderList()
    filter()
  })

  root.replaceChildren(
    element('div', { className: 'mao-builder' }, [
      element('div', { className: 'mao-pick' }, [element('div', { className: 'mao-toolbar' }, [search, preset]), list]),
      element('aside', { className: 'mao-result', attributes: { id: 'mao-result' } }, [
        ...(setup === undefined ? [] : [setup.panel]),
        element('label', { className: 'mao-name', text: 'Profile name ' }, [nameInput]),
        output,
      ]),
      summary,
    ]),
  )
  renderList()
  refresh()
}

const SetupSteps = ['Check', 'Preset', 'Review', 'Apply', 'Done'] as const
type SetupStep = (typeof SetupSteps)[number]
const stepIndex = (step: string) => SetupSteps.findIndex(each => each === step)

/** A JSON object out of a payload the browser fetched: named, so every reader below works on the decoded shape. */
type JsonRecord = Readonly<Record<string, JsonValue>>

const isRecord = (value: JsonValue | undefined): value is JsonRecord => typeof value === 'object' && value !== null && !Array.isArray(value)
const recordsOf = (value: JsonValue | undefined): ReadonlyArray<JsonRecord> => (Array.isArray(value) ? value.filter(isRecord) : [])
const textOf = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : JSON.stringify(value ?? null))
/** A preview value: `null` there means the setting is unset, so the default applies. */
const valueOf = (value: JsonValue | undefined): string => (value === null || value === undefined ? 'default' : JSON.stringify(value))

/**
 * The apply flow `mao setup --web` adds to the page: Check (the installation answers, start from what it sets) →
 * Preset (the builder) → Review (the server previews the result against the current config) → Apply (refused when
 * the config changed since the review) → Done. The fragment's bootstrap is traded once for the session cookie and the
 * CSRF token every later call repeats.
 */
const setupPanel = (options: {
  readonly bootstrap: string
  readonly catalog: CatalogData
  readonly state: () => BuilderState
  readonly name: () => string
}) => {
  const steps = element(
    'ol',
    { className: 'mao-steps', attributes: { 'data-setup-steps': '' } },
    SetupSteps.map(step => element('li', { text: step, attributes: { 'data-step': step } })),
  )
  const message = element('p', { className: 'mao-explain', attributes: { 'data-setup-message': '', 'aria-live': 'polite' } })
  const detail = element('ul', { className: 'mao-diff', attributes: { 'data-setup-preview': '' } })
  const target = element('select', { attributes: { 'aria-label': 'Apply to', 'data-setup-target': '' } }, [
    element('option', { text: 'Apply to: this installation', attributes: { value: 'installation' } }),
    element('option', { text: 'Apply to: a profile, and use it', attributes: { value: 'profile' } }),
  ])
  const review = element('button', { text: 'Review', attributes: { type: 'button', 'data-setup': 'review' } })
  const apply = element('button', { text: 'Apply', attributes: { type: 'button', 'data-setup': 'apply', disabled: '' } })
  let planId: string | undefined

  const at = (step: SetupStep) => {
    const current = stepIndex(step)
    for (const item of steps.querySelectorAll<HTMLElement>('[data-step]')) {
      const index = stepIndex(item.dataset['step'] ?? '')
      item.className = index < current ? 'done' : index === current ? 'current' : ''
    }
    steps.dataset['current'] = step
  }
  /** The session the exchange answers: the cookie the browser keeps, and the CSRF token every call repeats. */
  let opened: { readonly status: number; readonly payload: JsonRecord; readonly csrf: string | undefined } | undefined
  const exchange = async () => {
    if (opened !== undefined) return opened
    const response = await fetch('/api/setup/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bootstrap: options.bootstrap }),
    })
    const payload: JsonValue = await response.json().catch(() => ({}))
    const record = isRecord(payload) ? payload : {}
    opened = { status: response.status, payload: record, csrf: typeof record['csrf'] === 'string' ? record['csrf'] : undefined }
    return opened
  }
  const call = async (method: 'GET' | 'POST', route: string, body?: JsonValue) => {
    const session = await exchange()
    // A refused exchange is the answer: the session it would have created does not exist, and its hint says why.
    if (session.csrf === undefined) return { status: session.status, payload: session.payload }
    const headers = new Headers({ 'x-maocode-csrf': session.csrf })
    if (body !== undefined) headers.set('content-type', 'application/json')
    const init: RequestInit = { method, credentials: 'same-origin', headers }
    if (body !== undefined) init.body = JSON.stringify(body)
    const response = await fetch(`/api/setup/${route}`, init)
    const payload: JsonValue = await response.json().catch(() => ({}))
    return { status: response.status, payload: isRecord(payload) ? payload : {} }
  }
  const fail = (payload: JsonRecord) => {
    message.textContent = `${textOf(payload['error'])}. ${textOf(payload['hint'])}`
  }

  const previewRows = (preview: JsonRecord) => {
    const changes = recordsOf(preview['changes']).filter(change => change['action'] !== 'unchanged')
    if (changes.length > 0 || preview['changes'] !== undefined)
      return changes.map(
        change => `${change['action'] === 'unset' ? '−' : '~'} ${textOf(change['key'])}: ${valueOf(change['from'])} → ${valueOf(change['to'])}`,
      )
    return recordsOf(preview['diff']).map(row => `~ ${textOf(row['key'])}: ${valueOf(row['base'])} → ${valueOf(row['value'])}`)
  }

  review.addEventListener('click', () => {
    const state = options.state()
    const document =
      target.value === 'installation'
        ? ProfileBuilder.exportDocument({ catalog: options.catalog, state, exportedAt: new Date().toISOString() })
        : ProfileBuilder.profileFile({ catalog: options.catalog, state, name: options.name(), description: 'Built with mao setup --web.' })
    message.textContent = 'Asking your installation what this would change…'
    void call('POST', 'review', { target: target.value, document, use: true }).then(({ status, payload }) => {
      if (status !== 200) return fail(payload)
      planId = typeof payload['planId'] === 'string' ? payload['planId'] : undefined
      const rows = previewRows(isRecord(payload['preview']) ? payload['preview'] : {})
      detail.replaceChildren(...rows.map(row => element('li', { className: 'change', text: row })))
      message.textContent =
        target.value === 'installation'
          ? rows.length === 0
            ? 'Your installation already has all of this: nothing to write.'
            : `Writes ${rows.length} setting${rows.length === 1 ? '' : 's'} to your installation config.`
          : `Saves the profile ${options.name()} (${rows.length} setting${rows.length === 1 ? '' : 's'} against the defaults) and makes it your default.`
      apply.disabled = planId === undefined
      at('Review')
    })
  })
  apply.addEventListener('click', () => {
    if (planId === undefined) return
    apply.disabled = true
    at('Apply')
    void call('POST', 'apply', { planId }).then(({ status, payload }) => {
      planId = undefined
      if (status === 409) {
        fail(payload)
        at('Preset')
        return
      }
      if (status !== 200) return fail(payload)
      const applied = isRecord(payload['applied']) ? payload['applied'] : {}
      message.textContent = `Done. ${textOf(applied['hint'])}`
      detail.replaceChildren()
      at('Done')
    })
  })

  return {
    panel: element('section', { className: 'mao-setup', attributes: { 'data-setup-panel': '' } }, [
      steps,
      message,
      element('div', { className: 'mao-setup-actions' }, [target, review, apply]),
      detail,
    ]),
    /** Check: the installation answers; returns what it already sets, as a starting point. */
    check: async () => {
      at('Check')
      const { status, payload } = await call('GET', 'state')
      if (status !== 200) {
        fail(payload)
        return undefined
      }
      const diff = isRecord(payload['diff']) ? payload['diff'] : {}
      const settings = recordsOf(diff['groups']).flatMap(group =>
        recordsOf(group['settings']).flatMap(entry => (typeof entry['key'] === 'string' ? [{ key: entry['key'], value: entry['value'] }] : [])),
      )
      message.textContent = `Connected to your installation: ${settings.length} setting${settings.length === 1 ? ' differs' : 's differ'} from the defaults. Pick plugins, then Review.`
      at('Preset')
      return ProfileBuilder.stateFromSettings(options.catalog, settings)
    },
    /** A change after a review makes that review stale: back to Preset. */
    invalidate: () => {
      if (planId === undefined) return
      planId = undefined
      apply.disabled = true
      detail.replaceChildren()
      message.textContent = 'You changed the selection: review again before applying.'
      at('Preset')
    },
  }
}
