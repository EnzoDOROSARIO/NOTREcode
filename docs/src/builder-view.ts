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
 * The "build your profile" page: toggle built-ins, edit their key settings, and read the result as a `notre config
 * import` string, a profile file and `notre config set` lines. Everything runs in the browser; the URL fragment keeps
 * the state, so a configuration is a link.
 */
export const mountBuilder = (root: HTMLElement, data: BuilderData) => {
  const catalog = data.catalog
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
    const error = element('p', { className: 'notre-error', attributes: { 'aria-live': 'polite' } })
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
    return element('div', { className: 'notre-setting', attributes: { 'data-setting': setting.key } }, [
      element('label', { attributes: { for: id } }, [element('code', { text: setting.key })]),
      input,
      element('p', { className: 'notre-explain', text: explanation ?? setting.description }),
      element('p', { className: 'notre-meta', text: `default ${show(setting.default)} · applies ${setting.apply}` }),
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
    const body = element('details', { className: 'notre-settings', attributes: changed ? { open: '' } : {} }, [
      element('summary', { text: `Settings (${settings.length})` }),
      ...key.map(setting => settingRow(setting, keyed[setting.key])),
      ...more.map(setting => settingRow(setting, undefined)),
    ])
    body.hidden = !toggle.checked
    return element(
      'article',
      {
        className: 'notre-plugin',
        attributes: { 'data-plugin': plugin.id, 'data-search': `${plugin.id} ${plugin.description} ${entry?.pitch ?? ''}`.toLowerCase() },
      },
      [
        element('div', { className: 'notre-plugin-head' }, [
          toggle,
          element('label', { attributes: { for: `plugin-${plugin.id}` } }, [element('strong', { text: plugin.id })]),
          element('span', { className: `notre-badge ${plugin.enabledByDefault ? 'on' : 'off'}`, text: plugin.enabledByDefault ? 'default on' : 'default off' }),
          element('a', { text: 'details', attributes: { href: `/catalog/${plugin.id}/` } }),
        ]),
        element('p', { className: 'notre-explain', text: entry?.pitch ?? plugin.description }),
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
    return element('section', { className: 'notre-output' }, [
      element('div', { className: 'notre-output-head' }, [element('h3', { text: options.title }), button]),
      element('p', { className: 'notre-explain', text: options.help }),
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
  const summary = element('a', { className: 'notre-summary', attributes: { href: '#notre-result', 'data-output': 'summary' } })
  const nameInput = element('input', { attributes: { type: 'text', value: 'my-setup', 'aria-label': 'Profile name', id: 'profile-name' } })
  const list = element('div', { className: 'notre-plugins' })
  const output = element('div', { className: 'notre-outputs', attributes: { 'aria-live': 'polite' } })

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
    const profile = ProfileBuilder.profileFile({ catalog, state, name, description: 'Built with the NOTREcode docs profile builder.' })
    const [share, profileShare] = await Promise.all([
      ProfileBuilder.shareString('notre1.', ProfileBuilder.exportDocument({ catalog, state, exportedAt: new Date().toISOString() })),
      ProfileBuilder.shareString('notreprofile1.', profile),
    ])
    if (token !== renderToken) return
    summary.textContent = list.length === 0 ? 'Defaults: nothing to apply' : `${list.length} change${list.length === 1 ? '' : 's'} · see the result`
    if (list.length === 0) {
      output.replaceChildren(
        element('p', {
          className: 'notre-empty',
          attributes: { 'data-output': 'empty' },
          text: 'These are the defaults: a fresh installation already runs this. Toggle a plugin or change a setting.',
        }),
      )
      return
    }
    const diff = element(
      'ul',
      { className: 'notre-diff', attributes: { 'data-output': 'diff' } },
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
      element('section', { className: 'notre-output' }, [
        element('h3', { text: `${list.length} change${list.length === 1 ? '' : 's'} from the defaults` }),
        diff,
      ]),
      copyBlock({
        name: 'share',
        title: 'Import string',
        text: `notre config import '${share}'`,
        help: 'Paste it in a terminal: it previews the changes. Add --apply --yes to write them to your installation config.',
      }),
      copyBlock({
        name: 'profile-share',
        title: `Profile ${name}`,
        text: `notre profiles import '${profileShare}'`,
        help: `Saves it as a named profile you switch to with notre --profile ${name} or notre profiles use ${name}. It previews first; add --apply --confirm to save it.`,
      }),
      copyBlock({
        name: 'profile',
        title: `Profile file .notrecode/profiles/${name}.json`,
        text: `${JSON.stringify(profile, null, 2)}\n`,
        help: 'Commit it in a project (.notrecode/profiles/) so each collaborator picks theirs, or keep it in ~/.notrecode/profiles/.',
      }),
      copyBlock({
        name: 'commands',
        title: 'One setting at a time',
        text: `${ProfileBuilder.setCommands(catalog, state).join('\n')}\n`,
        help: 'The same changes as notre config set lines.',
      }),
    )
  }

  const refresh = () => {
    for (const card of list.querySelectorAll<HTMLElement>('[data-plugin]')) {
      const plugin = catalog.plugins.find(each => each.id === card.dataset['plugin'])
      const settings = card.querySelector<HTMLElement>('.notre-settings')
      if (plugin !== undefined && settings !== null) settings.hidden = !ProfileBuilder.isEnabled(plugin, state)
    }
    void renderOutput()
  }

  search.addEventListener('input', filter)
  nameInput.addEventListener('input', () => void renderOutput())
  const presetOf = (value: string): BuilderState => {
    if (value === 'everything') return ProfileBuilder.everythingOn(catalog)
    const named = catalog.presets.find(each => `preset:${each.name}` === value)
    return named === undefined ? ProfileBuilder.emptyState : ProfileBuilder.presetState(catalog, named)
  }
  preset.addEventListener('change', () => {
    setState(presetOf(preset.value))
    renderList()
    filter()
  })

  root.replaceChildren(
    element('div', { className: 'notre-builder' }, [
      element('div', { className: 'notre-pick' }, [element('div', { className: 'notre-toolbar' }, [search, preset]), list]),
      element('aside', { className: 'notre-result', attributes: { id: 'notre-result' } }, [
        element('label', { className: 'notre-name', text: 'Profile name ' }, [nameInput]),
        output,
      ]),
      summary,
    ]),
  )
  renderList()
  refresh()
}
