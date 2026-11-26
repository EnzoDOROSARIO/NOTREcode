// Settings › Leftovers: what the installation no longer needs, grouped by kind, with a checkbox per removable item and a
// confirmation step before `leftovers.remove` runs. The list is the preview that removal takes ids from, so an item that
// disappeared meanwhile comes back as "kept" with the reason the owner gave. Blockers are shown inline, never hidden.
export default api => {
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
  const Input = Schema.Struct({})
  const Message = api.defineMessageUnion({
    Loaded: { report: Report },
    Removed: { outcomes: Removed },
    Failed: { error: Schema.String },
    Toggled: { id: Schema.String },
    Asked: {},
    Cancelled: {},
    Busy: {},
  })

  const failure = (fallback, error) => Message.Failed({ error: `${error?.message ?? fallback}. ${error?.hint ?? 'Retry in a moment.'}` })

  const Load = api.Command.define('LeftoversLoad', {
    args: {},
    messages: [Message.Loaded, Message.Failed],
    execute: () =>
      Effect.match(api.invoke('leftovers.list', {}), {
        onSuccess: output => {
          const report = decodeReport(output)
          return report._tag === 'Some' ? Message.Loaded({ report: report.value }) : failure('The list had an unexpected shape', undefined)
        },
        onFailure: error => failure('Leftovers could not be read', error),
      }),
  })

  const Remove = api.Command.define('LeftoversRemove', {
    args: { ids: Schema.Array(Schema.String) },
    messages: [Message.Removed, Message.Failed],
    execute: ({ ids }) =>
      Effect.match(api.invoke('leftovers.remove', { ids, confirm: true }), {
        onSuccess: output => {
          const removed = decodeRemoved(output)
          return removed._tag === 'Some' ? Message.Removed({ outcomes: removed.value }) : failure('The outcomes had an unexpected shape', undefined)
        },
        onFailure: error => failure('Leftovers could not be removed', error),
      }),
  })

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

  const when = since => (since === null ? '' : new Date(since).toISOString().slice(0, 10))

  const itemRow = (h, state, item, selected) =>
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
    const items = report.items.filter(item => item.kind === kind.kind)
    return h.section(
      [h.DataAttribute('kind', kind.kind), h.Style(groupStyle)],
      [
        h.h4(
          [h.Style({ margin: '0 0 4px', display: 'flex', gap: '8px', alignItems: 'baseline' })],
          [kind.kind, h.span([h.Style({ ...muted, fontWeight: 'normal' })], [kind.state === 'ok' ? `${kind.count}` : kind.state])],
        ),
        kind.message === null ? null : h.p([h.Style({ ...muted, margin: '0 0 4px' })], [kind.message]),
        items.length === 0
          ? null
          : h.ul(
              [h.Style({ margin: '0', padding: '0' })],
              items.map(item => itemRow(h, state, item, state.selected.includes(item.id))),
            ),
      ],
    )
  }

  const confirmBlock = (h, state, report, ids) => {
    const chosen = report.items.filter(item => ids.includes(item.id))
    return h.div(
      [h.Style({ display: 'flex', flexDirection: 'column', gap: '8px' })],
      [
        h.p([h.Style({ margin: '0' })], ['Remove these leftovers? This cannot be undone.']),
        h.ul(
          [h.Style({ margin: '0', paddingLeft: '20px' })],
          chosen.map(item => h.li([], [`${item.title} — ${item.detail}`])),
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
  }

  const outcomeBlock = (h, state, report) => {
    const outcomes = state.outcomes
    if (outcomes === null) return null
    const titleOf = id => report?.items.find(item => item.id === id)?.title ?? id
    return h.div(
      [h.Style({ display: 'flex', flexDirection: 'column', gap: '2px' })],
      outcomes.outcomes.map(outcome => h.p([h.Style({ margin: '0' })], [`${outcome.removed ? '✓' : '✗'} ${titleOf(outcome.id)}: ${outcome.message}`])),
    )
  }

  const view = api.defineView((state, _input, h) => {
    const report = state.report
    const removable = report === null ? [] : report.items.filter(item => item.removable)
    const nothing = report !== null && report.kinds.every(kind => kind.count === 0) && report.items.length === 0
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
        outcomeBlock(h, state, report),
        report === null
          ? null
          : nothing
            ? h.p([h.Style(muted)], ['Nothing to remove.'])
            : h.div(
                [],
                report.kinds.map(kind => kindBlock(h, state, report, kind)),
              ),
        report === null
          ? null
          : removable.length === 0 && !nothing
            ? h.p([h.Style(muted)], ['Nothing here is removable yet; the blockers above say what to do first.'])
            : null,
      ],
    )
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: () => [{ report: null, selected: [], pending: null, outcomes: null, busy: false, error: null }, [Load({})]],
    update: (state, message) => {
      switch (message._tag) {
        case 'Loaded':
          return { model: { ...state, report: message.report, busy: false, error: null } }
        case 'Removed':
          return {
            model: { ...state, outcomes: message.outcomes, selected: [], pending: null, busy: false, error: null },
            commands: [Load({})],
          }
        case 'Failed':
          return { model: { ...state, busy: false, pending: null, error: message.error } }
        case 'Toggled':
          return {
            model: {
              ...state,
              selected: state.selected.includes(message.id) ? state.selected.filter(id => id !== message.id) : [...state.selected, message.id],
            },
          }
        case 'Asked':
          return state.selected.length === 0 ? { model: state } : { model: { ...state, pending: [...state.selected], error: null } }
        case 'Cancelled':
          return { model: { ...state, pending: null, busy: false } }
        case 'Busy':
          return state.pending !== null && !state.busy
            ? { model: { ...state, busy: true, error: null }, commands: [Remove({ ids: state.pending })] }
            : state.busy
              ? { model: state }
              : { model: { ...state, busy: true, error: null }, commands: [Load({})] }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
