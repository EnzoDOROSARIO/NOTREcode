// The agent preset of a thread, picked in the thread header (thread.header.actions). The slot passes { threadId };
// the choices come from agentPresets.list, the current one from agentPresets.resolve, and a pick calls
// agentPresets.set, which applies from the thread's next turn. "Default" follows the installation default (`inherit`),
// "No preset" opts the thread out of it (`none`).
export default api => {
  const { Schema, Effect } = api
  const Entry = Schema.Struct({ id: Schema.String, name: Schema.String, description: Schema.String })
  const List = Schema.Struct({ presets: Schema.Array(Entry) })
  const Resolution = Schema.Struct({
    preset: Schema.NullOr(Schema.Struct({ id: Schema.String })),
    selectedBy: Schema.Literals(['thread', 'default', 'opted-out', 'none']),
  })
  const decodeList = Schema.decodeUnknownOption(List)
  const decodeResolution = Schema.decodeUnknownOption(Resolution)
  const State = Schema.Struct({
    presets: Schema.Array(Entry),
    current: Schema.NullOr(Schema.String),
    selectedBy: Schema.String,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })
  const Input = Schema.Struct({ threadId: Schema.String })
  const Message = api.defineMessageUnion({
    Loaded: { presets: Schema.Array(Entry), current: Schema.NullOr(Schema.String), selectedBy: Schema.String },
    Picked: { value: Schema.String },
    Saved: {},
    Failed: { error: Schema.String },
  })

  const failure = (error, action) =>
    Message.Failed({ error: `${error?.message ?? `The preset could not be ${action}`}. ${error?.hint ?? 'Retry, or use mao presets.'}` })

  const Load = api.Command.define('AgentPresetsLoad', {
    args: { threadId: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ threadId }) =>
      Effect.match(Effect.all([api.invoke('agentPresets.list', {}), api.invoke('agentPresets.resolve', { threadId })]), {
        onSuccess: ([list, resolution]) => {
          const presets = decodeList(list)
          const resolved = decodeResolution(resolution)
          if (presets._tag === 'None' || resolved._tag === 'None') return Message.Failed({ error: 'The presets had an unexpected shape; reload the page.' })
          return Message.Loaded({
            presets: presets.value.presets,
            current: resolved.value.preset?.id ?? null,
            selectedBy: resolved.value.selectedBy,
          })
        },
        onFailure: error => failure(error, 'read'),
      }),
  })

  const Save = api.Command.define('AgentPresetsSave', {
    args: { threadId: Schema.String, preset: Schema.String },
    messages: [Message.Saved, Message.Failed],
    execute: ({ threadId, preset }) =>
      Effect.match(api.invoke('agentPresets.set', { threadId, preset }), {
        onSuccess: () => Message.Saved(),
        onFailure: error => failure(error, 'saved'),
      }),
  })

  const selectStyle = {
    minHeight: '44px',
    maxWidth: 'min(240px, 50vw)',
    padding: '0 12px',
    border: '1px solid var(--mao-color-border)',
    borderRadius: '999px',
    background: 'var(--mao-color-bg)',
    color: 'var(--mao-color-fg)',
    font: 'inherit',
    cursor: 'pointer',
  }

  const inherit = 'inherit'
  const none = 'none'
  /** The select's value: the thread's own preset, its opt-out, or following the default. */
  const choiceOf = state => (state.selectedBy === 'thread' ? (state.current ?? inherit) : state.selectedBy === 'opted-out' ? none : inherit)
  const defaultLabel = state => (state.selectedBy === 'default' && state.current !== null ? `Default (${state.current})` : 'Default')

  const view = api.defineView((state, _input, h) =>
    h.span(
      [h.DataAttribute('agent-preset', state.current ?? 'none'), h.Style({ display: 'inline-flex', alignItems: 'center', gap: '4px' })],
      [
        h.select(
          [
            h.AriaLabel('Agent preset for the next turn'),
            h.Title(state.error ?? (state.current === null ? 'No agent preset' : `Agent preset: ${state.current} (${state.selectedBy})`)),
            h.Disabled(state.busy),
            h.Value(choiceOf(state)),
            h.OnChange(value => Message.Picked({ value })),
            h.Style(selectStyle),
          ],
          [
            h.option([h.Value(inherit), h.Selected(choiceOf(state) === inherit)], [defaultLabel(state)]),
            h.option([h.Value(none), h.Selected(choiceOf(state) === none)], ['No preset']),
            ...state.presets.map(preset =>
              h.option([h.Value(preset.id), h.Selected(preset.id === choiceOf(state)), h.Title(preset.description)], [preset.name]),
            ),
          ],
        ),
        state.error === null ? null : h.span([h.Role('alert'), h.Style({ color: 'var(--mao-color-danger)' })], ['!']),
      ],
    ),
  )

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [{ presets: [], current: null, selectedBy: 'none', busy: true, error: null }, [Load({ threadId: input.threadId })]],
    update: (state, message, input) => {
      switch (message._tag) {
        case 'Loaded':
          return { model: { ...state, presets: message.presets, current: message.current, selectedBy: message.selectedBy, busy: false, error: null } }
        case 'Picked': {
          return { model: { ...state, busy: true }, commands: [Save({ threadId: input.threadId, preset: message.value })] }
        }
        case 'Saved':
          return { model: state, commands: [Load({ threadId: input.threadId })] }
        case 'Failed':
          return { model: { ...state, busy: false, error: message.error } }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
