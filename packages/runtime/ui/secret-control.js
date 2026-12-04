// The secrets plugin's control for every `secret:ALIAS` field of any plugin's settings (a `SettingControl` for the
// `secret-ref` format): whether the alias is Set or Missing, a pick among the aliases this installation knows, and a new
// secret stored through `secrets.set`. Raycast's and Linear's pickers: one trigger, a filterable list under it, the
// create row last. 1Password's and Vercel's rule: a value is typed once into a password field and never drawn again.
export default api => effectUi(api)

/** The page sets `--mao-touch-target` to 44 px under a finger or on a phone; inline styles have no media query. */
const target = 'var(--mao-touch-target, 32px)'

const control = {
  minHeight: target,
  padding: '0 10px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '6px',
  background: 'var(--mao-color-bg-raised, transparent)',
  color: 'inherit',
  font: 'inherit',
  fontSize: '0.875em',
  cursor: 'pointer',
}

const mono = { fontFamily: 'var(--mao-font-mono, ui-monospace, monospace)' }

const styles = {
  root: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '0', width: '100%', color: 'var(--mao-color-fg)' },
  trigger: {
    ...control,
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    width: '100%',
    boxSizing: 'border-box',
    textAlign: 'start',
  },
  alias: { ...mono, flex: '1 1 auto', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  placeholder: { flex: '1 1 auto', color: 'var(--mao-color-fg-muted)' },
  status: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.8125em', color: 'var(--mao-color-fg-muted)', flex: 'none' },
  dot: tone => ({ width: '6px', height: '6px', borderRadius: '3px', background: tone, flex: 'none' }),
  chevron: { color: 'var(--mao-color-fg-muted)', flex: 'none' },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '8px',
    background: 'var(--mao-color-bg-raised, var(--mao-color-bg))',
    overflow: 'hidden',
  },
  filter: {
    minHeight: target,
    border: 'none',
    borderBottom: '1px solid var(--mao-color-border)',
    padding: '0 10px',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
  },
  list: { listStyle: 'none', margin: '0', padding: '4px', maxHeight: '240px', overflowY: 'auto' },
  option: selected => ({
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    width: '100%',
    minHeight: target,
    padding: '0 8px',
    border: 'none',
    borderRadius: '4px',
    background: selected ? 'var(--mao-color-bg-active, var(--mao-color-bg-muted, transparent))' : 'transparent',
    color: 'inherit',
    font: 'inherit',
    fontSize: '0.875em',
    textAlign: 'start',
    cursor: 'pointer',
  }),
  muted: { color: 'var(--mao-color-fg-muted)' },
  form: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', padding: '8px' },
  field: {
    minHeight: target,
    minWidth: '0',
    boxSizing: 'border-box',
    padding: '0 10px',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '6px',
    background: 'var(--mao-color-bg, transparent)',
    color: 'inherit',
    font: 'inherit',
  },
  primary: {
    ...control,
    borderColor: 'var(--mao-color-accent, var(--mao-color-border))',
    background: 'var(--mao-color-accent, transparent)',
    color: 'var(--mao-color-accent-fg, var(--mao-color-fg))',
  },
  alert: { margin: '0', flex: '1 1 100%', color: 'var(--mao-color-danger, var(--mao-color-fg))', fontSize: '0.8125em' },
  tone: {
    set: 'var(--mao-color-success, var(--mao-color-fg))',
    missing: 'var(--mao-color-warning, var(--mao-color-fg))',
  },
}

/** What `secrets.set` takes as an alias: letters, digits and underscores, not starting with a digit. */
const aliasPattern = /^[A-Za-z_][A-Za-z0-9_]*$/

/** The name a new secret starts from: the setting's own last word as a variable (`webPush.vapidKey` → `VAPID_KEY`). */
const suggestedName = setting =>
  (setting.split('.').pop() ?? '')
    .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
    .replace(/[^A-Za-z0-9_]/gu, '_')
    .toUpperCase()

const effectUi = api => {
  const { Schema, Effect } = api
  const Entry = Schema.Struct({ alias: Schema.String, state: Schema.Literals(['set', 'missing']) })
  const Report = Schema.Struct({ secrets: Schema.Array(Entry) })
  const decodeReport = Schema.decodeUnknownOption(Report)
  /** The field's value as the form hands it (JSON text): a reference names its alias; anything else names none. */
  const decodeAlias = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String.check(Schema.isPattern(/^secret:[A-Za-z0-9_]+$/))))
  const aliasOf = text => {
    const reference = decodeAlias(text)
    return reference._tag === 'Some' ? reference.value.slice('secret:'.length) : ''
  }
  const State = Schema.Struct({
    setting: Schema.String,
    label: Schema.String,
    /** The alias the field holds, `''` when it holds none. */
    alias: Schema.String,
    entries: Schema.NullOr(Schema.Array(Entry)),
    open: Schema.Boolean,
    query: Schema.String,
    /** The new secret being typed; its value lives here only until it is sent. */
    form: Schema.NullOr(Schema.Struct({ name: Schema.String, value: Schema.String })),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })
  const Message = api.ui.UiSchema.TaggedEnum({
    Loaded: {
      setting: Schema.String,
      label: Schema.String,
      alias: Schema.String,
      entries: Schema.NullOr(Schema.Array(Entry)),
      error: Schema.NullOr(Schema.String),
    },
    Toggled: {},
    Closed: {},
    Filtered: { query: Schema.String },
    Picked: { alias: Schema.String },
    Cleared: {},
    Creating: {},
    Named: { name: Schema.String },
    Typed: { value: Schema.String },
    Submitted: {},
    Stored: { alias: Schema.String },
    Refused: { error: Schema.String },
  })
  const Events = api.ui.UiSchema.TaggedEnum({ SettingChanged: { value: Schema.Json } })

  const failure = (error, fallback) => `${error?.message ?? fallback}. ${error?.hint ?? 'Retry in a moment.'}`

  class Read extends api.ui.Command.Service()('secret-control/Read', { args: {}, success: Message }) {}
  class Store extends api.ui.Command.Service()('secret-control/Store', { args: { alias: Schema.String, value: Schema.String }, success: Message }) {}
  const services = [
    Read.toLayer(
      Effect.succeed(() =>
        api.params.use(params => {
          const setting = params.setting ?? ''
          const label = params.label ?? setting
          const alias = aliasOf(params.value ?? 'null')
          return Effect.match(api.invoke('secrets.list', {}), {
            onSuccess: output => {
              const report = decodeReport(output)
              return report._tag === 'Some'
                ? Message.Loaded({ setting, label, alias, entries: report.value.secrets, error: null })
                : Message.Loaded({ setting, label, alias, entries: null, error: 'The secrets answered an unexpected shape; reload the page.' })
            },
            onFailure: error => Message.Loaded({ setting, label, alias, entries: null, error: failure(error, 'The secrets could not be read') }),
          })
        }),
      ),
    ),
    Store.toLayer(
      Effect.succeed(({ alias, value }) =>
        Effect.match(api.invoke('secrets.set', { alias, value }), {
          onSuccess: () => Message.Stored({ alias }),
          onFailure: error => Message.Refused({ error: failure(error, 'The value could not be stored') }),
        }),
      ),
    ),
  ]

  const stateOf = (state, alias) => state.entries?.find(entry => entry.alias === alias)?.state ?? 'missing'

  const button = (h, style, attrs, children, message) =>
    Object.entries(attrs)
      .reduce((element, [name, text]) => element.attr(name, text), h.button.attr('type', 'button'))
      .style(style)
      .on('click', message)
      .children(...children)

  const status = (h, state) =>
    h.span.style(styles.status).children(h.span.attr('aria-hidden', 'true').style(styles.dot(styles.tone[state])), state === 'set' ? 'Set' : 'Missing')

  const formView = (h, state) =>
    h.form
      .attr('data-secret-form', '')
      .style(styles.form)
      .on('submit', Message.Submitted())
      .children(
        h.input
          .attr('data-secret-name', '')
          .attr('aria-label', 'Name')
          .attr('placeholder', 'NAME')
          .attr('autocomplete', 'off')
          .attr('spellcheck', 'false')
          .style({ ...styles.field, ...mono, flex: '0 1 180px', textTransform: 'uppercase' })
          .value(state.form.name)
          .on('input', ({ value }) => Message.Named({ name: value })),
        h.input
          .attr('type', 'password')
          .attr('data-secret-value', '')
          .attr('aria-label', 'Value')
          .attr('placeholder', 'Value')
          .attr('autocomplete', 'new-password')
          .style({ ...styles.field, ...mono, flex: '1 1 180px' })
          .value(state.form.value)
          .on('input', ({ value }) => Message.Typed({ value })),
        button(h, styles.primary, { 'data-secret-save': '' }, [state.busy ? 'Saving…' : 'Save'], Message.Submitted()),
        button(h, control, { 'data-secret-cancel': '' }, ['Cancel'], Message.Closed()),
        state.error === null ? [] : h.p.attr('role', 'alert').style(styles.alert).children(state.error),
      )

  const listView = (h, state) => {
    const needle = state.query.trim().toLowerCase()
    const shown = (state.entries ?? []).filter(entry => needle === '' || entry.alias.toLowerCase().includes(needle))
    const listId = `secret-options-${state.setting}`
    return h.div
      .attr('data-secret-picker', state.setting)
      .style(styles.panel)
      .children(
        h.input
          .attr('type', 'search')
          .attr('data-secret-filter', '')
          .attr('aria-label', 'Find a secret')
          .attr('aria-controls', listId)
          .attr('placeholder', 'Find a secret')
          .attr('autocomplete', 'off')
          .style(styles.filter)
          .value(state.query)
          .on('input', ({ value }) => Message.Filtered({ query: value })),
        h.ul
          .attr('id', listId)
          .attr('role', 'listbox')
          .attr('aria-label', `Secrets for ${state.label}`)
          .style(styles.list)
          .children(
            ...shown.map(entry =>
              h.li
                .key(entry.alias)
                .children(
                  button(
                    h,
                    styles.option(entry.alias === state.alias),
                    { role: 'option', 'aria-selected': String(entry.alias === state.alias), 'data-secret-option': entry.alias },
                    [h.span.style(styles.alias).children(entry.alias), status(h, entry.state)],
                    Message.Picked({ alias: entry.alias }),
                  ),
                ),
            ),
            state.entries === null || shown.length > 0
              ? []
              : h.li.style({ ...styles.muted, padding: '8px', fontSize: '0.875em' }).children('No secret matches.'),
            state.alias === ''
              ? []
              : h.li.children(
                  button(
                    h,
                    styles.option(false),
                    { role: 'option', 'aria-selected': 'false', 'data-secret-option-none': '' },
                    [h.span.style(styles.muted).children('No secret')],
                    Message.Cleared(),
                  ),
                ),
            h.li.children(button(h, styles.option(false), { 'data-secret-new': '' }, [h.span.children('New secret…')], Message.Creating())),
          ),
        state.form === null ? [] : formView(h, state),
        state.form === null && state.error !== null
          ? h.p
              .attr('role', 'alert')
              .style({ ...styles.alert, padding: '0 8px 8px' })
              .children(state.error)
          : [],
      )
  }

  const Picker = api.html.Html.component({ name: 'SecretControl', model: State, message: Message, events: Events }).make({
    init: $ => $.set({ setting: '', label: '', alias: '', entries: null, open: false, query: '', form: null, busy: true, error: null }).run(Read.make({})),
    update: {
      Loaded: ($, message) =>
        $.evolve({ setting: message.setting, label: message.label, alias: message.alias, entries: message.entries, error: message.error, busy: false }),
      Toggled: $ => $.evolve({ open: !$.model.open, query: '', form: null }),
      Closed: $ => $.evolve({ open: false, query: '', form: null, error: null }),
      Filtered: ($, { query }) => $.evolve({ query }),
      Picked: ($, { alias }) => $.evolve({ open: false, query: '', alias }).emit(Events.SettingChanged({ value: `secret:${alias}` })),
      Cleared: $ => $.evolve({ open: false, query: '', alias: '' }).emit(Events.SettingChanged({ value: null })),
      Creating: $ => {
        const typed = $.model.query.trim().toUpperCase()
        return $.evolve({ form: { name: aliasPattern.test(typed) ? typed : suggestedName($.model.setting), value: '' }, error: null })
      },
      Named: ($, { name }) => ($.model.form === null ? $ : $.evolve({ form: { ...$.model.form, name: name.toUpperCase() }, error: null })),
      Typed: ($, { value }) => ($.model.form === null ? $ : $.evolve({ form: { ...$.model.form, value }, error: null })),
      Submitted: $ => {
        const form = $.model.form
        if (form === null || $.model.busy) return $
        if (!aliasPattern.test(form.name)) return $.evolve({ error: 'A name is letters, digits and underscores, not starting with a digit.' })
        if (form.value === '') return $.evolve({ error: 'Paste the value to store.' })
        return $.evolve({ busy: true, error: null }).run(Store.make({ alias: form.name, value: form.value }))
      },
      Stored: ($, { alias }) =>
        $.evolve({
          busy: false,
          open: false,
          form: null,
          query: '',
          alias,
          entries: [...($.model.entries ?? []).filter(entry => entry.alias !== alias), { alias, state: 'set' }],
        }).emit(Events.SettingChanged({ value: `secret:${alias}` })),
      Refused: ($, { error }) => $.evolve({ busy: false, error }),
    },
    view: (h, state) => {
      const shown = state.alias === '' ? 'none' : stateOf(state, state.alias)
      return h.div
        .attr('data-touch-targets', '')
        .style(styles.root)
        .on('keydown', ({ key }) => (key === 'Escape' && state.open ? Message.Closed() : undefined))
        .children(
          button(
            h,
            styles.trigger,
            {
              'data-secret-control': state.setting,
              'data-secret-state': shown,
              'aria-expanded': String(state.open),
              'aria-haspopup': 'listbox',
              'aria-label': `${state.label}: ${state.alias === '' ? 'no secret' : `secret ${state.alias}, ${shown === 'set' ? 'set' : 'missing'}`}`,
            },
            [
              state.alias === '' ? h.span.style(styles.placeholder).children('Choose a secret') : h.span.style(styles.alias).children(state.alias),
              state.alias === '' ? [] : status(h, shown),
              h.span.attr('aria-hidden', 'true').style(styles.chevron).children('▾'),
            ],
            Message.Toggled(),
          ),
          state.open ? listView(h, state) : [],
          !state.open && state.error !== null ? h.p.attr('role', 'alert').style(styles.alert).children(state.error) : [],
        )
    },
  })
  return { component: Picker.pipe(api.ui.Component.provide(services)), events: Events }
}
