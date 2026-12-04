// Settings › Secrets: every `secret:ALIAS` this installation references — the variable it reads, the backend that
// resolves it, whether that resolves on the server, and where the alias is written. A page module so the section ships
// with the plugin: the answer never carries a value, its length or a hash, so it is safe to draw, copy or export.
// Removing a stored key is the person's decision, so a row asks first and the call carries the `confirm: true` its
// operation requires.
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

const field = {
  minHeight: target,
  minWidth: '0',
  boxSizing: 'border-box',
  padding: '0 10px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '6px',
  background: 'var(--mao-color-bg-raised, transparent)',
  color: 'inherit',
  font: 'inherit',
}

const mono = { fontFamily: 'var(--mao-font-mono, ui-monospace, monospace)' }

const styles = {
  section: { display: 'flex', flexDirection: 'column', gap: '8px', color: 'var(--mao-color-fg)' },
  header: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  filter: { ...field, flex: '1 1 140px' },
  button: control,
  primary: {
    ...control,
    borderColor: 'var(--mao-color-accent, var(--mao-color-border))',
    background: 'var(--mao-color-accent, transparent)',
    color: 'var(--mao-color-accent-fg, var(--mao-color-fg))',
  },
  danger: { ...control, color: 'var(--mao-color-danger, var(--mao-color-fg))' },
  table: {
    listStyle: 'none',
    margin: '0',
    padding: '0',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '6px',
    overflow: 'hidden',
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px 12px',
    padding: '8px 12px',
    borderTop: '1px solid var(--mao-color-border)',
  },
  first: { borderTop: 'none' },
  main: { display: 'flex', flexDirection: 'column', gap: '2px', flex: '1 1 260px', minWidth: '0' },
  title: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: '0' },
  alias: { ...mono, fontWeight: '600', overflowWrap: 'anywhere' },
  meta: { color: 'var(--mao-color-fg-muted)', fontSize: '0.8125em', overflowWrap: 'anywhere' },
  status: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.8125em' },
  dot: tone => ({ width: '6px', height: '6px', borderRadius: '3px', background: tone, flex: 'none' }),
  source: {
    ...mono,
    padding: '0 6px',
    borderRadius: '4px',
    background: 'var(--mao-color-bg-muted, transparent)',
    color: 'var(--mao-color-fg-muted)',
    fontSize: '0.75em',
  },
  actions: { display: 'flex', gap: '6px', flex: 'none' },
  form: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', flex: '1 1 100%' },
  name: { ...field, ...mono, flex: '0 1 200px', textTransform: 'uppercase' },
  value: { ...field, ...mono, flex: '1 1 220px' },
  question: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', flex: '1 1 100%' },
  questionText: { margin: '0', flex: '1 1 240px', fontSize: '0.875em' },
  empty: { margin: '0', padding: '12px', color: 'var(--mao-color-fg-muted)', fontSize: '0.875em' },
  alert: { margin: '0', color: 'var(--mao-color-danger, var(--mao-color-fg))', fontSize: '0.875em' },
  tone: {
    set: 'var(--mao-color-success, var(--mao-color-fg))',
    missing: 'var(--mao-color-warning, var(--mao-color-fg))',
  },
}

/** What `secrets.set` takes as an alias: letters, digits and underscores, not starting with a digit. */
const aliasPattern = /^[A-Za-z_][A-Za-z0-9_]*$/

/** The answer's shapes, the two calls, and what each message does: `{ state, run }`, `run` the calls to start. */
const secrets = api => {
  const { Schema, Effect } = api
  const Place = Schema.Struct({ source: Schema.String, where: Schema.String })
  const Entry = Schema.Struct({
    alias: Schema.String,
    variable: Schema.String,
    state: Schema.Literals(['set', 'missing']),
    store: Schema.NullOr(Schema.String),
    uses: Schema.Array(Place),
    createdAt: Schema.NullOr(Schema.Number),
    updatedAt: Schema.NullOr(Schema.Number),
    lastUsedAt: Schema.NullOr(Schema.Number),
  })
  const Problem = Schema.Struct({ source: Schema.String, problem: Schema.String, hint: Schema.String })
  const Report = Schema.Struct({ secrets: Schema.Array(Entry), problems: Schema.Array(Problem) })
  const decodeReport = Schema.decodeUnknownOption(Report)
  const State = Schema.Struct({
    entries: Schema.NullOr(Schema.Array(Entry)),
    problems: Schema.Array(Problem),
    busy: Schema.Boolean,
    /** When the list was read: every "3d ago" is drawn against it, so a redraw never moves a time. */
    now: Schema.Number,
    /** The alias whose removal is being asked about: nothing is deleted until a person confirms it. */
    pending: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    /** The filter typed above the list; matches the alias, its variable and where it is used. */
    query: Schema.String,
    /**
     * The value being typed: a new alias (`adding`) or a row's. The value lives here only until it is sent, and the
     * form closes on the answer, so it is never drawn again.
     */
    form: Schema.NullOr(
      Schema.Struct({ alias: Schema.String, value: Schema.String, adding: Schema.Boolean, replace: Schema.Boolean, error: Schema.NullOr(Schema.String) }),
    ),
  })

  /** The read: `{ entries, problems, now }`, or the error the section carries as its text. */
  const list = Effect.match(
    Effect.zip(
      api.invoke('secrets.list', {}),
      Effect.clockWith(clock => clock.currentTimeMillis),
    ),
    {
      onSuccess: ([output, now]) => {
        const report = decodeReport(output)
        return report._tag === 'Some'
          ? { entries: report.value.secrets, problems: report.value.problems, now }
          : { error: 'secrets.list answered an unexpected shape; reload the page.' }
      },
      onFailure: error => ({ error: `${error?.message ?? 'The secrets could not be read'}. ${error?.hint ?? 'Retry in a moment.'}` }),
    },
  )

  /** The removal: `{ alias }`, or the error that says why the key is still there. */
  const forget = alias =>
    Effect.match(api.invoke('secrets.remove', { alias, confirm: true }), {
      onSuccess: () => ({ alias }),
      onFailure: error => ({ error: `${error?.message ?? 'The key could not be removed'}. ${error?.hint ?? 'Retry in a moment.'}` }),
    })

  /** The store: `{ alias }`, or the error that says why the value was not kept. */
  const store = form =>
    Effect.match(api.invoke('secrets.set', form.replace ? { alias: form.alias, value: form.value, replace: true } : { alias: form.alias, value: form.value }), {
      onSuccess: () => ({ alias: form.alias }),
      onFailure: error => ({ error: `${error?.message ?? 'The value could not be stored'}. ${error?.hint ?? 'Retry in a moment.'}` }),
    })

  const started = () => ({ entries: null, problems: [], busy: true, now: 0, pending: null, error: null, query: '', form: null })

  const formProblem = form =>
    !aliasPattern.test(form.alias)
      ? 'A name is letters, digits and underscores, not starting with a digit.'
      : form.value === ''
        ? 'Paste the value to store.'
        : null

  const transition = (state, message) => {
    switch (message._tag) {
      case 'Loaded':
        return { state: { ...state, entries: message.entries, problems: message.problems, now: message.now, busy: false, error: null }, run: [] }
      case 'Failed':
        return { state: { ...state, busy: false, error: message.error }, run: [] }
      case 'Refreshed':
        return state.busy ? { state, run: [] } : { state: { ...state, busy: true, error: null }, run: [{ _tag: 'Read' }] }
      case 'Asked':
        return { state: { ...state, pending: message.alias }, run: [] }
      case 'Kept':
        return { state: { ...state, pending: null }, run: [] }
      case 'Confirmed':
        return { state: { ...state, pending: null, busy: true, error: null }, run: [{ _tag: 'Forget', alias: message.alias }] }
      case 'Removed':
        return { state: { ...state, busy: true, error: null }, run: [{ _tag: 'Read' }] }
      case 'Denied':
        return { state: { ...state, busy: false, error: message.error }, run: [] }
      case 'Filtered':
        return { state: { ...state, query: message.query }, run: [] }
      case 'Opened':
        return {
          state: { ...state, pending: null, form: { alias: message.alias, value: '', adding: message.alias === '', replace: message.replace, error: null } },
          run: [],
        }
      case 'Named':
        return state.form === null
          ? { state, run: [] }
          : { state: { ...state, form: { ...state.form, alias: message.alias.toUpperCase(), error: null } }, run: [] }
      case 'Typed':
        return state.form === null ? { state, run: [] } : { state: { ...state, form: { ...state.form, value: message.value, error: null } }, run: [] }
      case 'Closed':
        return { state: { ...state, form: null }, run: [] }
      case 'Submitted': {
        const form = state.form
        if (form === null) return { state, run: [] }
        const problem = formProblem(form)
        if (problem !== null) return { state: { ...state, form: { ...form, error: problem } }, run: [] }
        return { state: { ...state, busy: true, error: null }, run: [{ _tag: 'Store', form }] }
      }
      case 'Stored':
        return { state: { ...state, form: null, busy: true, error: null }, run: [{ _tag: 'Read' }] }
      case 'Refused':
        return { state: { ...state, busy: false, form: state.form === null ? null : { ...state.form, error: message.error } }, run: [] }
    }
  }

  return { Entry, Problem, State, list, forget, store, started, transition }
}

const messageFields = (Schema, Entry, Problem) => ({
  Loaded: { entries: Schema.Array(Entry), problems: Schema.Array(Problem), now: Schema.Number },
  Failed: { error: Schema.String },
  Refreshed: {},
  /** A removal was asked for: the row draws the question until a person confirms it or keeps the key. */
  Asked: { alias: Schema.String },
  Kept: {},
  Confirmed: { alias: Schema.String },
  Removed: {},
  Denied: { error: Schema.String },
  Filtered: { query: Schema.String },
  /** A form opened: `alias` empty adds a new secret, else it sets (or, `replace`, replaces) that row's value. */
  Opened: { alias: Schema.String, replace: Schema.Boolean },
  Named: { alias: Schema.String },
  Typed: { value: Schema.String },
  Closed: {},
  Submitted: {},
  Stored: {},
  Refused: { error: Schema.String },
})

const placeText = place => `${place.source}: ${place.where}`

/** A config path as the setting a person knows: `plugins.builtin.decide.config.jev.credential` is `decide.jev.credential`. */
const settingText = where => where.replace(/^plugins\.[^.]+\.([^.]+)\.config\./u, '$1.')

/** Where an alias is used, in one line: the first place, and how many more the tooltip names. */
const usedText = entry =>
  entry.uses.length === 0
    ? 'Used through the secrets mapping'
    : entry.uses.length === 1
      ? `Used by ${settingText(entry.uses[0].where)}`
      : `Used by ${settingText(entry.uses[0].where)} and ${entry.uses.length - 1} more`

/** A past time as GitHub's and Vercel's lists say it: `5m ago`, `2h ago`, `40d ago`, `3mo ago`, `2y ago`. */
const ago = (at, now) => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 60) return `${days}d ago`
  return days < 730 ? `${Math.floor(days / 30)}mo ago` : `${Math.floor(days / 365)}y ago`
}

/** The exact time behind an `ago`, for its tooltip: `2026-12-05 11:55 UTC`. */
const exact = at => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`

/**
 * When the key was stored, replaced and last resolved: `Created 3d ago · Updated 2h ago · Used 5m ago`. Created and
 * Updated are the stored key's (none for a value only the environment holds); a key never resolved says so.
 */
const timeParts = (entry, now) => [
  ...(entry.createdAt === null ? [] : [{ label: `Created ${ago(entry.createdAt, now)}`, title: `Created ${exact(entry.createdAt)}` }]),
  ...(entry.updatedAt === null || entry.updatedAt === entry.createdAt
    ? []
    : [{ label: `Updated ${ago(entry.updatedAt, now)}`, title: `Updated ${exact(entry.updatedAt)}` }]),
  entry.lastUsedAt === null
    ? { label: 'Never used', title: 'Nothing resolved it since maocode started recording' }
    : { label: `Used ${ago(entry.lastUsedAt, now)}`, title: `Last resolved ${exact(entry.lastUsedAt)}` },
]

const matches = (entry, query) => {
  const needle = query.trim().toLowerCase()
  return (
    needle === '' ||
    entry.alias.toLowerCase().includes(needle) ||
    entry.variable.toLowerCase().includes(needle) ||
    entry.uses.some(place => placeText(place).toLowerCase().includes(needle))
  )
}

const effectUi = api => {
  const { Schema, Effect } = api
  const { Entry, Problem, State, list, forget, store, started, transition } = secrets(api)
  const Message = api.ui.UiSchema.TaggedEnum(messageFields(Schema, Entry, Problem))
  const Events = api.ui.UiSchema.TaggedEnum({})
  const Form = Schema.Struct({
    alias: Schema.String,
    value: Schema.String,
    adding: Schema.Boolean,
    replace: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })

  class Read extends api.ui.Command.Service()('secrets/Read', { args: {}, success: Message }) {}
  class Forget extends api.ui.Command.Service()('secrets/Forget', { args: { alias: Schema.String }, success: Message }) {}
  class Store extends api.ui.Command.Service()('secrets/Store', { args: { form: Form }, success: Message }) {}
  const services = [
    Read.toLayer(
      Effect.succeed(() =>
        Effect.map(list, read =>
          'error' in read ? Message.Failed({ error: read.error }) : Message.Loaded({ entries: read.entries, problems: read.problems, now: read.now }),
        ),
      ),
    ),
    Forget.toLayer(
      Effect.succeed(({ alias }) => Effect.map(forget(alias), answer => ('error' in answer ? Message.Denied({ error: answer.error }) : Message.Removed()))),
    ),
    Store.toLayer(
      Effect.succeed(({ form }) => Effect.map(store(form), answer => ('error' in answer ? Message.Refused({ error: answer.error }) : Message.Stored()))),
    ),
  ]
  const commandOf = run => (run._tag === 'Read' ? Read.make({}) : run._tag === 'Store' ? Store.make({ form: run.form }) : Forget.make({ alias: run.alias }))
  const step = ($, message) => {
    const next = transition($.model, message)
    return $.set(next.state).run(...next.run.map(commandOf))
  }

  const button = (h, style, attrs, label, message) =>
    Object.entries(attrs)
      .reduce((element, [name, text]) => element.attr(name, text), h.button.attr('type', 'button'))
      .style(style)
      .on('click', message)
      .children(label)

  /** Vercel's and GitHub's secret forms: a name (when adding), the value as a password field, Save and Cancel. */
  const formView = (h, form) =>
    h.form
      .attr('data-secret-form', form.adding ? '' : form.alias)
      .style(styles.form)
      .on('submit', Message.Submitted())
      .children(
        form.adding
          ? h.input
              .attr('data-secret-name', '')
              .attr('aria-label', 'Name')
              .attr('placeholder', 'NAME')
              .attr('autocomplete', 'off')
              .attr('spellcheck', 'false')
              .style(styles.name)
              .value(form.alias)
              .on('input', ({ value }) => Message.Named({ alias: value }))
          : [],
        h.input
          .attr('type', 'password')
          .attr('data-secret-value', '')
          .attr('aria-label', `Value of ${form.adding ? 'the new secret' : `secret:${form.alias}`}`)
          .attr('placeholder', 'Value')
          .attr('autocomplete', 'new-password')
          .style(styles.value)
          .value(form.value)
          .on('input', ({ value }) => Message.Typed({ value })),
        button(h, styles.primary, { 'data-secret-save': form.alias }, 'Save', Message.Submitted()),
        button(h, styles.button, { 'data-secret-cancel': form.alias }, 'Cancel', Message.Closed()),
        form.error === null
          ? []
          : h.p
              .attr('role', 'alert')
              .style({ ...styles.alert, flex: '1 1 100%' })
              .children(form.error),
      )

  const question = (h, entry) =>
    h.div
      .attr('data-secret-remove-confirm', entry.alias)
      .style(styles.question)
      .children(
        h.p
          .style(styles.questionText)
          .children(`Remove the stored key for secret:${entry.alias} from ${entry.store}? A config that writes it will read it as missing.`),
        button(
          h,
          styles.danger,
          { 'data-secret-remove-confirmed': entry.alias, 'aria-label': `Confirm removing secret:${entry.alias}` },
          'Remove it',
          Message.Confirmed({ alias: entry.alias }),
        ),
        button(h, styles.button, { 'data-secret-keep': entry.alias, 'aria-label': `Keep secret:${entry.alias}` }, 'Keep', Message.Kept()),
      )

  const actions = (h, entry) =>
    h.div
      .style(styles.actions)
      .children(
        entry.state === 'missing'
          ? button(
              h,
              styles.primary,
              { 'data-secret-set': entry.alias, 'aria-label': `Set secret:${entry.alias}` },
              'Set value',
              Message.Opened({ alias: entry.alias, replace: false }),
            )
          : button(
              h,
              styles.button,
              { 'data-secret-replace': entry.alias, 'aria-label': `Replace secret:${entry.alias}` },
              'Replace',
              Message.Opened({ alias: entry.alias, replace: true }),
            ),
        entry.store === null
          ? []
          : button(
              h,
              styles.danger,
              { 'data-secret-remove': entry.alias, 'aria-label': `Remove secret:${entry.alias} from ${entry.store}` },
              'Remove',
              Message.Asked({ alias: entry.alias }),
            ),
      )

  const row = (h, entry, index, state) => {
    const editing = state.form !== null && !state.form.adding && state.form.alias === entry.alias
    return h.li
      .key(entry.alias)
      .attr('data-secret-alias', entry.alias)
      .attr('data-secret-store', entry.store === null ? '' : entry.store)
      .attr('data-secret-state', entry.state)
      .style(index === 0 ? { ...styles.row, ...styles.first } : styles.row)
      .children(
        h.div.style(styles.main).children(
          h.div
            .style(styles.title)
            .children(
              h.span.style(styles.alias).children(entry.alias),
              h.span
                .style(styles.status)
                .children(h.span.attr('aria-hidden', 'true').style(styles.dot(styles.tone[entry.state])), entry.state === 'set' ? 'Set' : 'Missing'),
              entry.store === null ? [] : h.span.attr('title', `Resolved from ${entry.store}`).style(styles.source).children(entry.store),
            ),
          h.span
            .attr('title', entry.uses.map(placeText).join('\n'))
            .style(styles.meta)
            .children(`${entry.variable} · ${usedText(entry)}`),
          h.span
            .attr('data-secret-times', '')
            .style(styles.meta)
            .children(
              ...timeParts(entry, state.now).flatMap((part, index) => [index === 0 ? [] : ' · ', h.span.attr('title', part.title).children(part.label)]),
            ),
        ),
        state.pending === entry.alias ? question(h, entry) : editing ? [] : actions(h, entry),
        editing ? formView(h, state.form) : [],
      )
  }

  const Section = api.html.Html.component({ name: 'Secrets', model: State, message: Message, events: Events }).make({
    init: $ => $.set(started()).run(Read.make({})),
    update: Object.fromEntries(Object.keys(messageFields(Schema, Entry, Problem)).map(tag => [tag, step])),
    view: (h, state) => {
      const entries = state.entries
      const shown = entries === null ? [] : entries.filter(entry => matches(entry, state.query))
      const adding = state.form !== null && state.form.adding
      return (
        h.section
          .attr('data-secrets-settings', entries === null ? 'loading' : 'loaded')
          .attr('aria-label', 'Secrets')
          // Inline styles have no media query: the page grows these controls to 44 px under a finger.
          .attr('data-touch-targets', '')
          .style(styles.section)
          .children(
            h.div.style(styles.header).children(
              h.input
                .attr('type', 'search')
                .attr('data-secrets-filter', '')
                .attr('aria-label', 'Filter secrets')
                .attr('placeholder', 'Filter secrets')
                .style(styles.filter)
                .value(state.query)
                .on('input', ({ value }) => Message.Filtered({ query: value })),
              button(h, styles.primary, { 'data-secrets-add': '' }, 'Add secret', Message.Opened({ alias: '', replace: false })),
              button(h, styles.button, { 'aria-label': 'Refresh' }, state.busy && entries === null ? 'Refreshing…' : 'Refresh', Message.Refreshed()),
            ),
            adding ? h.div.style({ ...styles.table, padding: '8px 12px' }).children(formView(h, state.form)) : [],
            state.error === null ? [] : h.p.attr('role', 'alert').style(styles.alert).children(state.error),
            ...state.problems.map(problem =>
              h.p
                .attr('role', 'alert')
                .attr('data-secret-problem', problem.source)
                .style(styles.alert)
                .children(`${problem.source} could not be read: ${problem.problem}. ${problem.hint}`),
            ),
            entries === null
              ? []
              : entries.length === 0 && state.problems.length === 0
                ? h.p.style({ ...styles.table, ...styles.empty }).children('No secret yet. Add one, then use secret:NAME wherever a setting asks for a key.')
                : shown.length === 0
                  ? h.p.style({ ...styles.table, ...styles.empty }).children(`No secret matches “${state.query.trim()}”.`)
                  : h.ul
                      .attr('aria-label', 'Secrets')
                      .style(styles.table)
                      .children(...shown.map((entry, index) => row(h, entry, index, state))),
          )
      )
    },
  })
  return { component: Section.pipe(api.ui.Component.provide(services)), events: Events }
}
