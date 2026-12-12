// A slot item, written for the plugin UI API: drawn wherever the shell places `statusbar.items` (the sidebar footer
// in the web app), as an Effect UI component the page mounts. It emits no event: a slot item changes nothing but itself.
export default api => {
  const Model = api.Schema.Struct({ pinned: api.Schema.Boolean })
  const Message = api.ui.UiSchema.TaggedEnum({ Toggled: {} })
  const Events = api.ui.UiSchema.TaggedEnum({})
  const Status = api.html.Html.component({ name: 'ScratchpadStatus', model: Model, message: Message, events: Events }).make({
    init: () => ({ pinned: false }),
    update: { Toggled: $ => $.evolve({ pinned: !$.model.pinned }) },
    view: (h, state) =>
      h.button
        .attr('type', 'button')
        .attr('aria-pressed', state.pinned ? 'true' : 'false')
        .attr('data-scratchpad-status', state.pinned ? 'pinned' : 'free')
        .on('click', Message.Toggled())
        .style({
          minHeight: '28px',
          padding: '0 8px',
          border: '1px solid var(--notre-color-border)',
          borderRadius: '6px',
          background: state.pinned ? 'var(--notre-color-bg-active)' : 'transparent',
          color: 'var(--notre-color-fg-muted)',
          font: '12px/1 inherit',
          cursor: 'pointer',
        })
        .children(state.pinned ? 'Pinned' : 'Pin'),
  })
  return { component: Status, events: Events }
}
