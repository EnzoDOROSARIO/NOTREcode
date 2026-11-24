// A panel body: its default export receives the plugin UI API (Schema, defineView, hosted, invoke…) from the page.
// Each open Scratchpad tab gets its own State, saved with the layout and checked against `State` when restored.
export default api => {
  const State = api.Schema.Struct({ text: api.Schema.String })
  const Message = api.defineMessageUnion({ Edited: { text: api.Schema.String } })
  const Input = api.Schema.Record(api.Schema.String, api.Schema.Json)
  const view = api.defineView((state, _input, h) =>
    h.textarea([
      h.AriaLabel('Scratchpad'),
      h.Value(state.text),
      h.OnInput(text => Message.Edited({ text })),
      h.DataAttribute('scratchpad', ''),
      h.Style({
        boxSizing: 'border-box',
        width: '100%',
        height: '100%',
        padding: '16px',
        border: '0',
        resize: 'none',
        background: 'var(--mao-color-bg)',
        color: 'var(--mao-color-fg)',
        font: '14px/1.6 var(--mao-font-mono, ui-monospace, monospace)',
        outline: 'none',
      }),
    ]),
  )
  return api.hosted({
    State,
    Message,
    Input,
    init: () => ({ text: '' }),
    update: (_state, message) => ({ model: { text: message.text } }),
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
