// Settings › Leftovers: what the installation no longer needs, grouped by kind, with a checkbox per removable item and a
// confirmation step before `leftovers.remove` runs. The list is the preview that removal takes ids from, so an item that
// disappeared meanwhile comes back as "kept" with the reason the owner gave. Blockers are shown inline, never hidden.
// An Effect UI component on a page with the plugin UI API v2, the Foldkit body on an older page; both share the calls
// and one transition per message.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

const sectionStyle = { display: 'flex', flexDirection: 'column', gap: '12px', padding: '4px 0' }
const headerStyle = { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }
const rowStyle = { display: 'flex', gap: '12px', alignItems: 'flex-start', minHeight: '44px', padding: '4px 0', cursor: 'pointer' }
const boxStyle = { width: '20px', height: '20px', margin: '0', accentColor: 'var(--mao-color-accent)' }
const muted = { color: 'var(--mao-color-fg-muted)' }
const groupStyle = { margin: '8px 0 0' }
const buttonStyle = {
  minHeight: '44px',
  padding: '0 12px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '6px',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  cursor: 'pointer',
}
const dangerStyle = { ...buttonStyle, borderColor: 'var(--mao-color-danger, var(--mao-color-border))' }
const kindTitleStyle = { margin: '0 0 4px', display: 'flex', gap: '8px', alignItems: 'baseline' }
const confirmStyle = { display: 'flex', flexDirection: 'column', gap: '8px' }
const outcomesStyle = { display: 'flex', flexDirection: 'column', gap: '2px' }

const when = since => (since === null ? '' : new Date(since).toISOString().slice(0, 10))

/** What the section draws from its state, the same on either host. */
const shapeOf = state => {
  const report = state.report
  const removable = report === null ? [] : report.items.filter(item => item.removable)
  const nothing = report !== null && report.kinds.every(kind => kind.count === 0) && report.items.length === 0
  return { report, nothing, noneRemovable: report !== null && removable.length === 0 && !nothing }
}
const itemsOf = (report, kind) => report.items.filter(item => item.kind === kind.kind)
const kindCount = kind => (kind.state === 'ok' ? `${kind.count}` : kind.state)
const chosenOf = (report, ids) => report.items.filter(item => ids.includes(item.id))
const outcomeLines = (state, report) => {
  if (state.outcomes === null) return null
  const titleOf = id => report?.items.find(item => item.id === id)?.title ?? id
  return state.outcomes.outcomes.map(outcome => `${outcome.removed ? '✓' : '✗'} ${titleOf(outcome.id)}: ${outcome.message}`)
}

/** The section's shapes, its two calls and what each message does: `{ state, run }`, `run` the calls to make next. */
const leftoversOf = api => {
  const { Schema, Effect } = api

  const Leftover = Schema.Struct({
    id: Schema.String,
    kind: Schema.String,
    title: Schema.String,
    detail: Schema.String,
    since: Schema.NullOr(Schema.Number),
    removable: Schema.Boolean,
    blocker: Schema.NullOr(Schema.String),
  })
  const KindReport = Schema.Struct({
    kind: Schema.String,
    state: Schema.Literals(['ok', 'unavailable', 'failed']),
    count: Schema.Number,
    message: Schema.NullOr(Schema.String),
  })
  const Report = Schema.Struct({ items: Schema.Array(Leftover), kinds: Schema.Array(KindReport) })
  const Outcome = Schema.Struct({ id: Schema.String, removed: Schema.Boolean, message: Schema.String })
  const Removed = Schema.Struct({ outcomes: Schema.Array(Outcome) })
  const decodeReport = Schema.decodeUnknownOption(Report)
  const decodeRemoved = Schema.decodeUnknownOption(Removed)

  const State = Schema.Struct({
    report: Schema.NullOr(Report),
    /** Ids ticked for removal. */
    selected: Schema.Array(Schema.String),
    /** The ids a confirmation step is asking about; null when there is no step open. */
    pending: Schema.NullOr(Schema.Array(Schema.String)),
    outcomes: Schema.NullOr(Removed),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })
  const messageFields = {
    Loaded: { report: Report },
    Removed: { outcomes: Removed },
    Failed: { error: Schema.String },
    Toggled: { id: Schema.String },
    Asked: {},
    Cancelled: {},
    Busy: {},
  }

  const failure = (fallback, error) => ({ _tag: 'Failed', error: `${error?.message ?? fallback}. ${error?.hint ?? 'Retry in a moment.'}` })

  const load = () =>
    Effect.match(api.invoke('leftovers.list', {}), {
      onSuccess: output => {
        const report = decodeReport(output)
        return report._tag === 'Some' ? { _tag: 'Loaded', report: report.value } : failure('The list had an unexpected shape', undefined)
      },
      onFailure: error => failure('Leftovers could not be read', error),
    })

  const remove = ids =>
    Effect.match(api.invoke('leftovers.remove', { ids, confirm: true }), {
      onSuccess: output => {
        const removed = decodeRemoved(output)
        return removed._tag === 'Some' ? { _tag: 'Removed', outcomes: removed.value } : failure('The outcomes had an unexpected shape', undefined)
      },
      onFailure: error => failure('Leftovers could not be removed', error),
    })

  /** A call's answer as the host's own Message. */
  const messageOf = (Message, answer) => {
    switch (answer._tag) {
      case 'Loaded':
        return Message.Loaded({ report: answer.report })
      case 'Removed':
        return Message.Removed({ outcomes: answer.outcomes })
      case 'Failed':
        return Message.Failed({ error: answer.error })
    }
  }

  const started = () => ({ report: null, selected: [], pending: null, outcomes: null, busy: false, error: null })

  const transition = (state, message) => {
    switch (message._tag) {
      case 'Loaded':
        return { state: { ...state, report: message.report, busy: false, error: null }, run: [] }
      case 'Removed':
        return { state: { ...state, outcomes: message.outcomes, selected: [], pending: null, busy: false, error: null }, run: [{ load: true }] }
      case 'Failed':
        return { state: { ...state, busy: false, pending: null, error: message.error }, run: [] }
      case 'Toggled':
        return {
          state: {
            ...state,
            selected: state.selected.includes(message.id) ? state.selected.filter(id => id !== message.id) : [...state.selected, message.id],
          },
          run: [],
        }
      case 'Asked':
        return state.selected.length === 0 ? { state, run: [] } : { state: { ...state, pending: [...state.selected], error: null }, run: [] }
      case 'Cancelled':
        return { state: { ...state, pending: null, busy: false }, run: [] }
      case 'Busy':
        if (state.pending !== null && !state.busy) return { state: { ...state, busy: true, error: null }, run: [{ remove: state.pending }] }
        if (state.busy) return { state, run: [] }
        return { state: { ...state, busy: true, error: null }, run: [{ load: true }] }
    }
  }

  /** One planned call as an Effect answering a host Message. */
  const callOf = (Message, run) => Effect.map('remove' in run ? remove(run.remove) : load(), answer => messageOf(Message, answer))

  return { State, messageFields, callOf, started, transition }
}

const effectUi = api => {
  const { Schema } = api
  const leftovers = leftoversOf(api)
  const Message = api.ui.UiSchema.TaggedEnum(leftovers.messageFields)
  const Events = api.ui.UiSchema.TaggedEnum({})

  class Load extends api.ui.Command.Service()('leftovers/Load', { args: {}, success: Message }) {}
  class Remove extends api.ui.Command.Service()('leftovers/Remove', { args: { ids: Schema.Array(Schema.String) }, success: Message }) {}
  const services = [
    Load.toLayer(api.Effect.succeed(() => leftovers.callOf(Message, { load: true }))),
    Remove.toLayer(api.Effect.succeed(({ ids }) => leftovers.callOf(Message, { remove: ids }))),
  ]
  const step = ($, message) => {
    const next = leftovers.transition($.model, message)
    return $.set(next.state).run(...next.run.map(run => ('remove' in run ? Remove.make({ ids: run.remove }) : Load.make())))
  }

  const itemRow = (h, item, selected) =>
    h.li
      .key(item.id)
      .attr('data-leftover', item.id)
      .style({ listStyle: 'none' })
      .children(
        h.label.style({ ...rowStyle, cursor: item.removable ? 'pointer' : 'default' }).children(
          item.removable
            ? h.input
                .attr('type', 'checkbox')
                .checked(selected)
                .on('change', () => Message.Toggled({ id: item.id }))
                .style(boxStyle)
            : h.span.attr('aria-label', 'blocked').style({ width: '20px' }).children('✗'),
          h.span
            .style({ flex: '1' })
            .children(
              h.strong.children(item.title),
              h.br,
              h.span.style(muted).children(item.detail),
              ...(item.blocker === null ? [] : [h.span.style(muted).children(` Blocker: ${item.blocker}`)]),
            ),
          h.span.style(muted).children(when(item.since)),
        ),
      )

  const kindBlock = (h, state, report, kind) => {
    const items = itemsOf(report, kind)
    return h.section
      .key(kind.kind)
      .attr('data-kind', kind.kind)
      .style(groupStyle)
      .children(
        h.h4.style(kindTitleStyle).children(kind.kind, h.span.style({ ...muted, fontWeight: 'normal' }).children(kindCount(kind))),
        ...(kind.message === null ? [] : [h.p.style({ ...muted, margin: '0 0 4px' }).children(kind.message)]),
        ...(items.length === 0
          ? []
          : [h.ul.style({ margin: '0', padding: '0' }).children(...items.map(item => itemRow(h, item, state.selected.includes(item.id))))]),
      )
  }

  const confirmBlock = (h, state, report, ids) =>
    h.div.style(confirmStyle).children(
      h.p.style({ margin: '0' }).children('Remove these leftovers? This cannot be undone.'),
      h.ul
        .style({ margin: '0', paddingLeft: '20px' })
        .children(...chosenOf(report, ids).map(item => h.li.key(item.id).children(`${item.title} — ${item.detail}`))),
      h.div.style(headerStyle).children(
        h.button.attr('type', 'button').disabled(state.busy).on('click', Message.Cancelled()).style(buttonStyle).children('Cancel'),
        h.button
          .attr('type', 'button')
          .disabled(state.busy)
          .on('click', Message.Busy())
          .style(dangerStyle)
          .children(state.busy ? 'Removing…' : `Remove ${ids.length}`),
      ),
    )

  const Section = api.html.Html.component({ name: 'LeftoversSettings', model: leftovers.State, message: Message, events: Events }).make({
    init: $ => $.set(leftovers.started()).run(Load.make()),
    update: { Loaded: step, Removed: step, Failed: step, Toggled: step, Asked: step, Cancelled: step, Busy: step },
    view: (h, state) => {
      const { report, nothing, noneRemovable } = shapeOf(state)
      const outcomes = outcomeLines(state, report)
      return h.section
        .attr('data-leftovers-settings', 'section')
        .attr('aria-label', 'Leftovers')
        .style(sectionStyle)
        .children(
          h.div.style(headerStyle).children(
            h.strong.style({ flex: '1' }).children(report === null ? 'Leftovers…' : `${report.items.length} leftover(s)`),
            h.button
              .attr('type', 'button')
              .disabled(state.busy || state.pending !== null)
              .on('click', Message.Busy())
              .style(buttonStyle)
              .children(state.busy ? 'Refreshing…' : 'Refresh'),
          ),
          ...(state.error === null ? [] : [h.p.attr('role', 'alert').style(muted).children(state.error)]),
          ...(state.pending !== null && report !== null
            ? [confirmBlock(h, state, report, state.pending)]
            : state.selected.length === 0
              ? []
              : [
                  h.button
                    .attr('type', 'button')
                    .disabled(state.busy)
                    .on('click', Message.Asked())
                    .style(dangerStyle)
                    .children(`Remove selected (${state.selected.length})`),
                ]),
          ...(outcomes === null ? [] : [h.div.style(outcomesStyle).children(...outcomes.map(line => h.p.style({ margin: '0' }).children(line)))]),
          ...(report === null
            ? []
            : nothing
              ? [h.p.style(muted).children('Nothing to remove.')]
              : [h.div.children(...report.kinds.map(kind => kindBlock(h, state, report, kind)))]),
          ...(noneRemovable ? [h.p.style(muted).children('Nothing here is removable yet; the blockers above say what to do first.')] : []),
        )
    },
  })

  return { component: Section.pipe(api.ui.Component.provide(services)), events: Events }
}

const foldkit = api => {
  const { Schema } = api
  const leftovers = leftoversOf(api)
  const Input = Schema.Struct({})
  const Message = api.defineMessageUnion(leftovers.messageFields)

  const Load = api.Command.define('LeftoversLoad', {
    args: {},
    messages: [Message.Loaded, Message.Failed],
    execute: () => leftovers.callOf(Message, { load: true }),
  })
  const Remove = api.Command.define('LeftoversRemove', {
    args: { ids: Schema.Array(Schema.String) },
    messages: [Message.Removed, Message.Failed],
    execute: ({ ids }) => leftovers.callOf(Message, { remove: ids }),
  })

  const itemRow = (h, item, selected) =>
    h.li(
      [h.DataAttribute('leftover', item.id), h.Style({ listStyle: 'none' })],
      [
        h.label(
          [h.Style({ ...rowStyle, cursor: item.removable ? 'pointer' : 'default' })],
          [
            item.removable
              ? h.input([h.Type('checkbox'), h.Checked(selected), h.OnChange(() => Message.Toggled({ id: item.id })), h.Style(boxStyle)])
              : h.span([h.AriaLabel('blocked'), h.Style({ width: '20px' })], ['✗']),
            h.span(
              [h.Style({ flex: '1' })],
              [
                h.strong([], [item.title]),
                h.br(),
                h.span([h.Style(muted)], [item.detail]),
                item.blocker === null ? null : h.span([h.Style(muted)], [` Blocker: ${item.blocker}`]),
              ],
            ),
            h.span([h.Style(muted)], [when(item.since)]),
          ],
        ),
      ],
    )

  const kindBlock = (h, state, report, kind) => {
    const items = itemsOf(report, kind)
    return h.section(
      [h.DataAttribute('kind', kind.kind), h.Style(groupStyle)],
      [
        h.h4([h.Style(kindTitleStyle)], [kind.kind, h.span([h.Style({ ...muted, fontWeight: 'normal' })], [kindCount(kind)])]),
        kind.message === null ? null : h.p([h.Style({ ...muted, margin: '0 0 4px' })], [kind.message]),
        items.length === 0
          ? null
          : h.ul(
              [h.Style({ margin: '0', padding: '0' })],
              items.map(item => itemRow(h, item, state.selected.includes(item.id))),
            ),
      ],
    )
  }

  const confirmBlock = (h, state, report, ids) =>
    h.div(
      [h.Style(confirmStyle)],
      [
        h.p([h.Style({ margin: '0' })], ['Remove these leftovers? This cannot be undone.']),
        h.ul(
          [h.Style({ margin: '0', paddingLeft: '20px' })],
          chosenOf(report, ids).map(item => h.li([], [`${item.title} — ${item.detail}`])),
        ),
        h.div(
          [h.Style(headerStyle)],
          [
            h.button([h.Type('button'), h.Disabled(state.busy), h.OnClick(Message.Cancelled()), h.Style(buttonStyle)], ['Cancel']),
            h.button(
              [h.Type('button'), h.Disabled(state.busy), h.OnClick(Message.Busy()), h.Style(dangerStyle)],
              [state.busy ? 'Removing…' : `Remove ${ids.length}`],
            ),
          ],
        ),
      ],
    )

  const view = api.defineView((state, _input, h) => {
    const { report, nothing, noneRemovable } = shapeOf(state)
    const outcomes = outcomeLines(state, report)
    return h.section(
      [h.DataAttribute('leftovers-settings', 'section'), h.AriaLabel('Leftovers'), h.Style(sectionStyle)],
      [
        h.div(
          [h.Style(headerStyle)],
          [
            h.strong([h.Style({ flex: '1' })], [report === null ? 'Leftovers…' : `${report.items.length} leftover(s)`]),
            h.button(
              [h.Type('button'), h.Disabled(state.busy || state.pending !== null), h.OnClick(Message.Busy()), h.Style(buttonStyle)],
              [state.busy ? 'Refreshing…' : 'Refresh'],
            ),
          ],
        ),
        state.error === null ? null : h.p([h.Role('alert'), h.Style(muted)], [state.error]),
        state.pending !== null && report !== null
          ? confirmBlock(h, state, report, state.pending)
          : state.selected.length === 0
            ? null
            : h.button(
                [h.Type('button'), h.Disabled(state.busy), h.OnClick(Message.Asked()), h.Style(dangerStyle)],
                [`Remove selected (${state.selected.length})`],
              ),
        outcomes === null
          ? null
          : h.div(
              [h.Style(outcomesStyle)],
              outcomes.map(line => h.p([h.Style({ margin: '0' })], [line])),
            ),
        report === null
          ? null
          : nothing
            ? h.p([h.Style(muted)], ['Nothing to remove.'])
            : h.div(
                [],
                report.kinds.map(kind => kindBlock(h, state, report, kind)),
              ),
        noneRemovable ? h.p([h.Style(muted)], ['Nothing here is removable yet; the blockers above say what to do first.']) : null,
      ],
    )
  })

  return api.hosted({
    State: leftovers.State,
    Message,
    Input,
    init: () => [leftovers.started(), [Load({})]],
    update: (state, message) => {
      const next = leftovers.transition(state, message)
      return { model: next.state, commands: next.run.map(run => ('remove' in run ? Remove({ ids: run.remove }) : Load({}))) }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
