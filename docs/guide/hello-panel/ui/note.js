// A panel body, written for the plugin UI API: the page hands it the namespaces it draws with (`api.ui` for
// `UiSchema`, `api.html` for `Html`) and it answers an Effect UI component plus the events it emits. The page mounts
// that component as an island, one per open Scratchpad tab, so each tab keeps its own model in the page (a reload starts
// empty: what must outlive the page belongs in an operation). The module bundles neither framework.
export default api => {
  const Model = api.Schema.Struct({ text: api.Schema.String })
  const Message = api.ui.UiSchema.TaggedEnum({ Edited: { text: api.Schema.String } })
  const Events = api.ui.UiSchema.TaggedEnum({})
  const Note = api.html.Html.component({ name: 'ScratchpadNote', model: Model, message: Message, events: Events }).make({
    init: () => ({ text: '' }),
    update: { Edited: ($, { text }) => $.set({ text }) },
    view: (h, state) =>
      h.textarea
        .attr('aria-label', 'Scratchpad')
        .attr('data-scratchpad', '')
        .value(state.text)
        .on('input', ({ value }) => Message.Edited({ text: value }))
        .style({
          boxSizing: 'border-box',
          width: '100%',
          height: '100%',
          padding: '16px',
          border: '0',
          resize: 'none',
          background: 'var(--notre-color-bg)',
          color: 'var(--notre-color-fg)',
          font: '14px/1.6 var(--notre-font-mono, ui-monospace, monospace)',
          outline: 'none',
        }),
  })
  return { component: Note, events: Events }
}
