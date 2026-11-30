// Settings › WebMCP: the MCP-B polyfill switch. A browser without native WebMCP (`document.modelContext`) registers the
// page's tools only when it opts into the polyfill, and that opt-in is this browser's own `localStorage` entry, so this
// section runs in the page (a plugin module), not in a sandboxed frame. The key is `polyfillKey` in src/contracts.ts.
export default api => effectUi(api)

const key = 'maocode.webmcp.polyfill'
const storage = () => globalThis.localStorage
const optedIn = () => storage()?.getItem(key) === 'mcp-b'
// Native when the page has the API without the opt-in (the polyfill installs it only after opting in).
const native = () => !optedIn() && typeof document !== 'undefined' && ('modelContext' in document || 'modelContext' in navigator)
/** Flips this browser's opt-in; a browser with WebMCP built in has nothing to flip. */
const flip = () => {
  if (native()) return false
  if (optedIn()) storage()?.removeItem(key)
  else storage()?.setItem(key, 'mcp-b')
  return true
}

const rowStyle = { display: 'flex', alignItems: 'center', gap: '12px', minHeight: '44px', cursor: 'pointer' }
const switchStyle = { width: '20px', height: '20px', margin: '0', accentColor: 'var(--mao-color-accent)' }
const noteStyle = { margin: '4px 0 0', color: 'var(--mao-color-fg-muted)', fontSize: '0.875em' }

const label = 'Load the MCP-B polyfill in this browser'
/** The note under the switch: a built-in API, or the reload an opt-out needs; null when there is nothing to say. */
const noteOf = (state, on, builtIn) => {
  if (builtIn) return 'This browser has WebMCP built in.'
  return state.toggles > 0 && !on ? 'Reload the page to unload the polyfill.' : null
}

const effectUi = api => {
  const { Schema, Effect } = api
  const State = Schema.Struct({ on: Schema.Boolean, builtIn: Schema.Boolean, toggles: Schema.Number })
  const Message = api.ui.UiSchema.TaggedEnum({ Read: { on: Schema.Boolean, builtIn: Schema.Boolean }, Toggled: {}, Flipped: { on: Schema.Boolean } })
  const Events = api.ui.UiSchema.TaggedEnum({})

  class Read extends api.ui.Command.Service()('webmcp/Read', { args: {}, success: Message }) {}
  class Flip extends api.ui.Command.Service()('webmcp/Flip', { args: {}, success: Message }) {}
  const services = [
    Read.toLayer(Effect.succeed(() => Effect.sync(() => Message.Read({ on: optedIn(), builtIn: native() })))),
    Flip.toLayer(
      Effect.succeed(() =>
        Effect.sync(() => {
          if (flip()) return Message.Flipped({ on: optedIn() })
          return Message.Read({ on: optedIn(), builtIn: native() })
        }),
      ),
    ),
  ]

  const Section = api.html.Html.component({ name: 'WebMcpSettings', model: State, message: Message, events: Events }).make({
    init: $ => $.set({ on: false, builtIn: false, toggles: 0 }).run(Read.make()),
    update: {
      Read: ($, { on, builtIn }) => $.evolve({ on, builtIn }),
      Toggled: $ => $.run(Flip.make()),
      Flipped: ($, { on }) => $.evolve({ on, toggles: $.model.toggles + 1 }),
    },
    view: (h, state) => {
      const note = noteOf(state, state.on, state.builtIn)
      return h.div.attr('data-webmcp-settings', state.on ? 'on' : 'off').children(
        h.label.style(rowStyle).children(
          h.input
            .attr('id', 'webmcp-polyfill')
            .attr('type', 'checkbox')
            .attr('role', 'switch')
            .checked(state.on)
            .disabled(state.builtIn)
            .attr('aria-checked', state.on ? 'true' : 'false')
            .on('change', Message.Toggled())
            .style(switchStyle),
          h.span.children(label),
        ),
        ...(note === null ? [] : [h.p.attr('id', 'webmcp-polyfill-note').style(noteStyle).children(note)]),
      )
    },
  })

  return { component: Section.pipe(api.ui.Component.provide(services)), events: Events }
}
