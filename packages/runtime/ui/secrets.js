// Settings › Secrets: every `secret:ALIAS` this installation references — the variable it reads, the backend that
// resolves it, whether that resolves on the server, and where the alias is written. A page module so the section ships
// with the plugin: the answer never carries a value, its length or a hash, so it is safe to draw, copy or export. An
// Effect UI component on a page with the plugin UI API v2, the Foldkit body on an older page; both share the shapes, the
// two calls and one transition per message. Removing a stored key is the person's decision, so a row asks first and the
// call carries the `confirm: true` its operation requires.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

const rowStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  minHeight: '44px',
  justifyContent: 'center',
  padding: '4px 0',
  borderTop: '1px solid var(--mao-color-border)',
}

const styles = {
  section: { display: 'flex', flexDirection: 'column', gap: '2px', color: 'var(--mao-color-fg)' },
  header: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  button: {
    minHeight: '44px',
    padding: '0 12px',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '6px',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer',
  },
  row: rowStyle,
  first: { ...rowStyle, borderTop: 'none' },
  name: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
  muted: { color: 'var(--mao-color-fg-muted)' },
  small: { color: 'var(--mao-color-fg-muted)', fontSize: '0.875em' },
  alert: { margin: '4px 0', color: 'var(--mao-color-danger, var(--mao-color-fg))' },
  tone: {
    set: 'var(--mao-color-success, var(--mao-color-fg))',
    missing: 'var(--mao-color-warning, var(--mao-color-fg))',
  },
  list: { listStyle: 'none', margin: '0', padding: '0' },
  danger: {
    minHeight: '44px',
    padding: '0 12px',
    alignSelf: 'flex-start',
    border: '1px solid var(--mao-color-danger, var(--mao-color-border))',
    borderRadius: '6px',
    background: 'transparent',
    color: 'var(--mao-color-danger, var(--mao-color-fg))',
    font: 'inherit',
    cursor: 'pointer',
  },
  question: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '6px 0', minHeight: '44px', justifyContent: 'center' },
  questionText: { margin: '0' },
  answers: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
}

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
  })
  const Problem = Schema.Struct({ source: Schema.String, problem: Schema.String, hint: Schema.String })
  const Report = Schema.Struct({ secrets: Schema.Array(Entry), problems: Schema.Array(Problem) })
  const decodeReport = Schema.decodeUnknownOption(Report)
  const State = Schema.Struct({
    entries: Schema.NullOr(Schema.Array(Entry)),
    problems: Schema.Array(Problem),
    busy: Schema.Boolean,
    /** The alias whose removal is being asked about: nothing is deleted until a person confirms it. */
    pending: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  })

  /** The read: `{ entries, problems }`, or the error the section carries as its text. */
  const list = Effect.match(api.invoke('secrets.list', {}), {
    onSuccess: output => {
      const report = decodeReport(output)
      return report._tag === 'Some'
        ? { entries: report.value.secrets, problems: report.value.problems }
        : { error: 'secrets.list answered an unexpected shape; reload the page.' }
    },
    onFailure: error => ({ error: `${error?.message ?? 'The secrets could not be read'}. ${error?.hint ?? 'Retry in a moment.'}` }),
  })

  /** The removal: `{ alias }`, or the error that says why the key is still there. */
  const forget = alias =>
    Effect.match(api.invoke('secrets.remove', { alias, confirm: true }), {
      onSuccess: () => ({ alias }),
      onFailure: error => ({ error: `${error?.message ?? 'The key could not be removed'}. ${error?.hint ?? 'Retry in a moment.'}` }),
    })

  const started = () => ({ entries: null, problems: [], busy: true, pending: null, error: null })

  const transition = (state, message) => {
    switch (message._tag) {
      case 'Loaded':
        return { state: { ...state, entries: message.entries, problems: message.problems, busy: false, error: null }, run: [] }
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
    }
  }

  return { Entry, Problem, State, list, forget, started, transition }
}

const messageFields = (Schema, Entry, Problem) => ({
  Loaded: { entries: Schema.Array(Entry), problems: Schema.Array(Problem) },
  Failed: { error: Schema.String },
  Refreshed: {},
  /** A removal was asked for: the row draws the question until a person confirms it or keeps the key. */
  Asked: { alias: Schema.String },
  Kept: {},
  Confirmed: { alias: Schema.String },
  Removed: {},
  Denied: { error: Schema.String },
})

const stateText = (entry, busy) => (busy && entry === null ? 'Refreshing…' : 'Refresh')

const effectUi = api => {
  const { Schema, Effect } = api
  const { Entry, Problem, State, list, forget, started, transition } = secrets(api)
  const Message = api.ui.UiSchema.TaggedEnum(messageFields(Schema, Entry, Problem))
  const Events = api.ui.UiSchema.TaggedEnum({})

  class Read extends api.ui.Command.Service()('secrets/Read', { args: {}, success: Message }) {}
  class Forget extends api.ui.Command.Service()('secrets/Forget', { args: { alias: Schema.String }, success: Message }) {}
  const services = [
    Read.toLayer(
      Effect.succeed(() =>
        Effect.map(list, read =>
          'error' in read ? Message.Failed({ error: read.error }) : Message.Loaded({ entries: read.entries, problems: read.problems }),
        ),
      ),
    ),
    Forget.toLayer(
      Effect.succeed(({ alias }) => Effect.map(forget(alias), answer => ('error' in answer ? Message.Denied({ error: answer.error }) : Message.Removed()))),
    ),
  ]
  const commandOf = run => (run._tag === 'Read' ? Read.make({}) : Forget.make({ alias: run.alias }))
  const step = ($, message) => {
    const next = transition($.model, message)
    return $.set(next.state).run(...next.run.map(commandOf))
  }

  const removeButton = (h, entry) =>
    h.button
      .attr('type', 'button')
      .attr('data-secret-remove', entry.alias)
      .attr('aria-label', `Remove secret:${entry.alias} from ${entry.store}`)
      .style(styles.danger)
      .on('click', Message.Asked({ alias: entry.alias }))
      .children('Remove')

  const question = (h, entry) =>
    h.div
      .attr('data-secret-remove-confirm', entry.alias)
      .style(styles.question)
      .children(
        h.p
          .style(styles.questionText)
          .children(`Remove the stored key for secret:${entry.alias} from ${entry.store}? A config that writes it will read it as missing.`),
        h.div.style(styles.answers).children(
          h.button
            .attr('type', 'button')
            .attr('data-secret-remove-confirmed', entry.alias)
            .attr('aria-label', `Confirm removing secret:${entry.alias}`)
            .style(styles.danger)
            .on('click', Message.Confirmed({ alias: entry.alias }))
            .children('Remove it'),
          h.button
            .attr('type', 'button')
            .attr('data-secret-keep', entry.alias)
            .attr('aria-label', `Keep secret:${entry.alias}`)
            .style(styles.button)
            .on('click', Message.Kept())
            .children('Keep'),
        ),
      )

  const row = (h, entry, index, pending) =>
    h.li
      .key(entry.alias)
      .attr('data-secret-alias', entry.alias)
      .attr('data-secret-store', entry.store === null ? '' : entry.store)
      .style(index === 0 ? styles.first : styles.row)
      .children(
        h.div
          .style(styles.name)
          .children(
            h.strong.children(entry.alias),
            h.span.style(styles.muted).children(entry.variable),
            h.span.style({ color: styles.tone[entry.state] }).children(entry.state === 'set' ? 'Set' : 'Missing'),
            entry.store === null ? [] : h.span.style(styles.small).children(`in ${entry.store}`),
          ),
        entry.state === 'missing' ? h.p.style(styles.small).children(`Export ${entry.variable} in the server's environment, then Refresh.`) : [],
        entry.uses.length === 0
          ? h.p.style(styles.small).children('Referenced through the "secrets" mapping; no document writes secret:ALIAS.')
          : h.ul.style(styles.list).children(...entry.uses.map(place => h.li.style(styles.small).children(`${place.source}: ${place.where}`))),
        entry.store === null ? [] : pending === entry.alias ? question(h, entry) : removeButton(h, entry),
      )

  const Section = api.html.Html.component({ name: 'Secrets', model: State, message: Message, events: Events }).make({
    init: $ => $.set(started()).run(Read.make({})),
    update: { Loaded: step, Failed: step, Refreshed: step, Asked: step, Kept: step, Confirmed: step, Removed: step, Denied: step },
    view: (h, state) => {
      const entries = state.entries
      return h.section
        .attr('data-secrets-settings', entries === null ? 'loading' : 'loaded')
        .attr('aria-label', 'Secrets')
        .style(styles.section)
        .children(
          h.div
            .style(styles.header)
            .children(
              h.p.style({ ...styles.muted, flex: '1', margin: '0' }).children('Values never leave the server.'),
              h.button
                .attr('type', 'button')
                .attr('aria-label', 'Refresh')
                .style(styles.button)
                .on('click', Message.Refreshed())
                .children(stateText(entries, state.busy)),
            ),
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
              ? h.p.style(styles.small).children('No secret references yet: nothing in this installation writes secret:ALIAS.')
              : h.ul.style(styles.list).children(...entries.map((entry, index) => row(h, entry, index, state.pending))),
        )
    },
  })
  return { component: Section.pipe(api.ui.Component.provide(services)), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const { Entry, Problem, State, list, forget, started, transition } = secrets(api)
  const Input = Schema.Struct({})
  const Message = api.defineMessageUnion(messageFields(Schema, Entry, Problem))

  const Read = api.Command.define('SecretsLoad', {
    args: {},
    messages: [Message.Loaded, Message.Failed],
    execute: () =>
      Effect.map(list, read => ('error' in read ? Message.Failed({ error: read.error }) : Message.Loaded({ entries: read.entries, problems: read.problems }))),
  })
  const Forget = api.Command.define('SecretsForget', {
    args: { alias: Schema.String },
    messages: [Message.Removed, Message.Denied],
    execute: ({ alias }) => Effect.map(forget(alias), answer => ('error' in answer ? Message.Denied({ error: answer.error }) : Message.Removed())),
  })
  const commandOf = run => (run._tag === 'Read' ? Read({}) : Forget({ alias: run.alias }))

  const removeButton = (h, entry) =>
    h.button(
      [
        h.Type('button'),
        h.DataAttribute('secret-remove', entry.alias),
        h.AriaLabel(`Remove secret:${entry.alias} from ${entry.store}`),
        h.OnClick(Message.Asked({ alias: entry.alias })),
        h.Style(styles.danger),
      ],
      ['Remove'],
    )

  const question = (h, entry) =>
    h.div(
      [h.DataAttribute('secret-remove-confirm', entry.alias), h.Style(styles.question)],
      [
        h.p(
          [h.Style(styles.questionText)],
          [`Remove the stored key for secret:${entry.alias} from ${entry.store}? A config that writes it will read it as missing.`],
        ),
        h.div(
          [h.Style(styles.answers)],
          [
            h.button(
              [
                h.Type('button'),
                h.DataAttribute('secret-remove-confirmed', entry.alias),
                h.AriaLabel(`Confirm removing secret:${entry.alias}`),
                h.OnClick(Message.Confirmed({ alias: entry.alias })),
                h.Style(styles.danger),
              ],
              ['Remove it'],
            ),
            h.button(
              [
                h.Type('button'),
                h.DataAttribute('secret-keep', entry.alias),
                h.AriaLabel(`Keep secret:${entry.alias}`),
                h.OnClick(Message.Kept()),
                h.Style(styles.button),
              ],
              ['Keep'],
            ),
          ],
        ),
      ],
    )

  const entryView = (h, entry, index, pending) =>
    h.li(
      [
        h.DataAttribute('secret-alias', entry.alias),
        h.DataAttribute('secret-store', entry.store === null ? '' : entry.store),
        h.Style(index === 0 ? styles.first : styles.row),
      ],
      [
        h.div(
          [h.Style(styles.name)],
          [
            h.strong([], [entry.alias]),
            h.span([h.Style(styles.muted)], [entry.variable]),
            h.span([h.Style({ color: styles.tone[entry.state] })], [entry.state === 'set' ? 'Set' : 'Missing']),
            entry.store === null ? null : h.span([h.Style(styles.small)], [`in ${entry.store}`]),
          ],
        ),
        entry.state === 'missing' ? h.p([h.Style(styles.small)], [`Export ${entry.variable} in the server's environment, then Refresh.`]) : null,
        entry.uses.length === 0
          ? h.p([h.Style(styles.small)], ['Referenced through the "secrets" mapping; no document writes secret:ALIAS.'])
          : h.ul(
              [h.Style(styles.list)],
              entry.uses.map(place => h.li([h.Style(styles.small)], [`${place.source}: ${place.where}`])),
            ),
        entry.store === null ? null : pending === entry.alias ? question(h, entry) : removeButton(h, entry),
      ],
    )

  const view = api.defineView((state, _input, h) => {
    const entries = state.entries
    return h.section(
      [h.DataAttribute('secrets-settings', entries === null ? 'loading' : 'loaded'), h.AriaLabel('Secrets'), h.Style(styles.section)],
      [
        h.div(
          [h.Style(styles.header)],
          [
            h.p([h.Style({ ...styles.muted, flex: '1', margin: '0' })], ['Values never leave the server.']),
            h.button(
              [h.Type('button'), h.Disabled(state.busy || entries === null), h.OnClick(Message.Refreshed()), h.Style(styles.button)],
              [state.busy ? 'Refreshing…' : 'Refresh'],
            ),
          ],
        ),
        state.error === null ? null : h.p([h.Role('alert'), h.Style(styles.alert)], [state.error]),
        ...state.problems.map(problem =>
          h.p(
            [h.Role('alert'), h.DataAttribute('secret-problem', problem.source), h.Style(styles.alert)],
            [`${problem.source} could not be read: ${problem.problem}. ${problem.hint}`],
          ),
        ),
        entries === null
          ? null
          : entries.length === 0 && state.problems.length === 0
            ? h.p([h.Style(styles.small)], ['No secret references yet: nothing in this installation writes secret:ALIAS.'])
            : h.ul(
                [h.Style(styles.list)],
                entries.map((entry, index) => entryView(h, entry, index, state.pending)),
              ),
      ],
    )
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: () => [started(), [Read({})]],
    update: (state, message) => {
      const next = transition(state, message)
      return { model: next.state, commands: next.run.map(commandOf) }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
