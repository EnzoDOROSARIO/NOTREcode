// A slot item: drawn wherever the shell places `statusbar.items` (the sidebar footer in the web app).
export default api => {
  const State = api.Schema.Struct({ pinned: api.Schema.Boolean })
  const Message = api.defineMessageUnion({ Toggled: {} })
  const Input = api.Schema.Record(api.Schema.String, api.Schema.Json)
  const view = api.defineView((state, _input, h) =>
    h.button(
      [
        h.Type('button'),
        h.AriaPressed(state.pinned),
        h.OnClick(Message.Toggled()),
        h.DataAttribute('scratchpad-status', state.pinned ? 'pinned' : 'free'),
        h.Style({
          minHeight: '28px',
          padding: '0 8px',
          border: '1px solid var(--mao-color-border)',
          borderRadius: '6px',
          background: state.pinned ? 'var(--mao-color-bg-active)' : 'transparent',
          color: 'var(--mao-color-fg-muted)',
          font: '12px/1 inherit',
          cursor: 'pointer',
        }),
      ],
      [state.pinned ? 'Pinned' : 'Pin'],
    ),
  )
  return api.hosted({
    State,
    Message,
    Input,
    init: () => ({ pinned: false }),
    update: state => ({ model: { pinned: !state.pinned } }),
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
