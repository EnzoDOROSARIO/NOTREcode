// Settings › WebMCP: the MCP-B polyfill switch. A browser without native WebMCP (`document.modelContext`) registers the
// page's tools only when it opts into the polyfill, and that opt-in is this browser's own `localStorage` entry, so this
// section runs in the page (a plugin module), not in a sandboxed frame. The key is `polyfillKey` in src/contracts.ts.
export default api => {
  const { Schema } = api
  const key = 'maocode.webmcp.polyfill'
  const storage = () => globalThis.localStorage
  const optedIn = () => storage()?.getItem(key) === 'mcp-b'
  // Native when the page has the API without the opt-in (the polyfill installs it only after opting in).
  const native = () => !optedIn() && typeof document !== 'undefined' && ('modelContext' in document || 'modelContext' in navigator)

  const State = Schema.Struct({ toggles: Schema.Number })
  const Input = Schema.Struct({})
  const Message = api.defineMessageUnion({ Toggled: {} })

  const rowStyle = { display: 'flex', alignItems: 'center', gap: '12px', minHeight: '44px', cursor: 'pointer' }
  const switchStyle = { width: '20px', height: '20px', margin: '0', accentColor: 'var(--mao-color-accent)' }
  const noteStyle = { margin: '4px 0 0', color: 'var(--mao-color-fg-muted)', fontSize: '0.875em' }

  const view = api.defineView((state, _input, h) => {
    const on = optedIn()
    const builtIn = native()
    return h.div(
      [h.DataAttribute('webmcp-settings', on ? 'on' : 'off')],
      [
        h.label(
          [h.Style(rowStyle)],
          [
            h.input([
              h.Id('webmcp-polyfill'),
              h.Type('checkbox'),
              h.Role('switch'),
              h.Checked(on),
              h.Disabled(builtIn),
              h.AriaChecked(on),
              h.OnChange(() => Message.Toggled()),
              h.Style(switchStyle),
            ]),
            h.span([], ['Load the MCP-B polyfill in this browser']),
          ],
        ),
        builtIn
          ? h.p([h.Id('webmcp-polyfill-note'), h.Style(noteStyle)], ['This browser has WebMCP built in.'])
          : state.toggles > 0 && !on
            ? h.p([h.Id('webmcp-polyfill-note'), h.Style(noteStyle)], ['Reload the page to unload the polyfill.'])
            : null,
      ],
    )
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: () => ({ toggles: 0 }),
    update: state => {
      if (native()) return { model: state }
      if (optedIn()) storage()?.removeItem(key)
      else storage()?.setItem(key, 'mcp-b')
      return { model: { toggles: state.toggles + 1 } }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
