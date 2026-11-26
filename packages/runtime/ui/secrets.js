// Settings › Secrets: every `secret:ALIAS` this installation references — the variable it reads, whether that variable
// is set on the server, and where the alias is written. A page module so the section ships with the plugin: the answer
// never carries a value, its length or a hash, so it is safe to draw, copy or export.
export default api => {
  const { Schema, Effect } = api
  const Place = Schema.Struct({ source: Schema.String, where: Schema.String })
  const Entry = Schema.Struct({
    alias: Schema.String,
    variable: Schema.String,
    state: Schema.Literals(['set', 'missing']),
    uses: Schema.Array(Place),
  })
  const Report = Schema.Struct({ secrets: Schema.Array(Entry) })
  const decodeReport = Schema.decodeUnknownOption(Report)
  const State = Schema.Struct({
    entries: Schema.NullOr(Schema.Array(Entry)),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })
  const Input = Schema.Struct({})
  const Message = api.defineMessageUnion({
    Loaded: { entries: Schema.Array(Entry) },
    Failed: { error: Schema.String },
    Refreshed: {},
  })

  const Load = api.Command.define('SecretsLoad', {
    args: {},
    messages: [Message.Loaded, Message.Failed],
    execute: () =>
      Effect.match(api.invoke('secrets.list', {}), {
        onSuccess: output => {
          const report = decodeReport(output)
          return report._tag === 'Some'
            ? Message.Loaded({ entries: report.value.secrets })
            : Message.Failed({ error: 'secrets.list answered an unexpected shape; reload the page.' })
        },
        onFailure: error => Message.Failed({ error: `${error?.message ?? 'The secrets could not be read'}. ${error?.hint ?? 'Retry in a moment.'}` }),
      }),
  })

  const section = { display: 'flex', flexDirection: 'column', gap: '2px', color: 'var(--mao-color-fg)' }
  const header = { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }
  const refresh = {
    minHeight: '44px',
    padding: '0 12px',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '6px',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer',
  }
  const rowStyle = {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minHeight: '44px',
    justifyContent: 'center',
    padding: '4px 0',
    borderTop: '1px solid var(--mao-color-border)',
  }
  const first = { ...rowStyle, borderTop: 'none' }
  const nameStyle = { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }
  const muted = { color: 'var(--mao-color-fg-muted)' }
  const small = { ...muted, fontSize: '0.875em' }
  const tone = {
    set: 'var(--mao-color-success, var(--mao-color-fg))',
    missing: 'var(--mao-color-warning, var(--mao-color-fg))',
  }

  const entryView = (h, entry, index) =>
    h.li(
      [h.DataAttribute('secret-alias', entry.alias), h.Style(index === 0 ? first : rowStyle)],
      [
        h.div(
          [h.Style(nameStyle)],
          [
            h.strong([], [entry.alias]),
            h.span([h.Style(muted)], [entry.variable]),
            h.span([h.Style({ color: tone[entry.state] })], [entry.state === 'set' ? 'Set' : 'Missing']),
          ],
        ),
        entry.state === 'missing' ? h.p([h.Style(small)], [`Export ${entry.variable} in the server's environment, then Refresh.`]) : null,
        entry.uses.length === 0
          ? h.p([h.Style(small)], ['Referenced through the "secrets" mapping; no document writes secret:ALIAS.'])
          : h.ul(
              [h.Style({ listStyle: 'none', margin: '0', padding: '0' })],
              entry.uses.map(place => h.li([h.Style(small)], [`${place.source}: ${place.where}`])),
            ),
      ],
    )

  const view = api.defineView((state, _input, h) => {
    const entries = state.entries
    return h.section(
      [h.DataAttribute('secrets-settings', entries === null ? 'loading' : 'loaded'), h.AriaLabel('Secrets'), h.Style(section)],
      [
        h.div(
          [h.Style(header)],
          [
            h.p([h.Style({ ...muted, flex: '1', margin: '0' })], ['Values never leave the server.']),
            h.button(
              [h.Type('button'), h.Disabled(state.busy || entries === null), h.OnClick(Message.Refreshed()), h.Style(refresh)],
              [state.busy ? 'Refreshing…' : 'Refresh'],
            ),
          ],
        ),
        state.error === null
          ? null
          : h.p([h.Role('alert'), h.Style({ margin: '4px 0', color: 'var(--mao-color-danger, var(--mao-color-fg))' })], [state.error]),
        entries === null
          ? null
          : entries.length === 0
            ? h.p([h.Style(small)], ['No secret references yet: nothing in this installation writes secret:ALIAS.'])
            : h.ul(
                [h.Style({ listStyle: 'none', margin: '0', padding: '0' })],
                entries.map((entry, index) => entryView(h, entry, index)),
              ),
      ],
    )
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: () => [{ entries: null, busy: true, error: null }, [Load({})]],
    update: (state, message) => {
      switch (message._tag) {
        case 'Loaded':
          return { model: { ...state, entries: message.entries, busy: false, error: null } }
        case 'Failed':
          return { model: { ...state, busy: false, error: message.error } }
        case 'Refreshed':
          return state.busy ? { model: state } : { model: { ...state, busy: true, error: null }, commands: [Load({})] }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
