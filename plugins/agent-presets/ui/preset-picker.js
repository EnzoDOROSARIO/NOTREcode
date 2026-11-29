// The agent preset of a thread, picked in the thread header (thread.header.actions). The slot passes { threadId };
// the choices come from agentPresets.list, the current one from agentPresets.resolve, and a pick calls
// agentPresets.set, which applies from the thread's next turn. "Default" follows the installation default (`inherit`),
// "No preset" opts the thread out of it (`none`). An Effect UI component on a page with the plugin UI API v2, the
// Foldkit body on an older page; both share the reads, the save and the choice rules.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

const inherit = 'inherit'
const none = 'none'

/** The select's value: the thread's own preset, its opt-out, or following the default. */
const choiceOf = state => (state.selectedBy === 'thread' ? (state.current ?? inherit) : state.selectedBy === 'opted-out' ? none : inherit)
const defaultLabel = state => (state.selectedBy === 'default' && state.current !== null ? `Default (${state.current})` : 'Default')
const titleOf = state => state.error ?? (state.current === null ? 'No agent preset' : `Agent preset: ${state.current} (${state.selectedBy})`)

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
const rootStyle = { display: 'inline-flex', alignItems: 'center', gap: '4px' }
const alertStyle = { color: 'var(--mao-color-danger)' }

/** The presets' shapes and calls: `{ presets, current, selectedBy }` or `{ error }` for a read, `{}` or `{ error }` for a save. */
const presets = api => {
  const { Schema, Effect } = api
  const Entry = Schema.Struct({ id: Schema.String, name: Schema.String, description: Schema.String })
  const decodeList = Schema.decodeUnknownOption(Schema.Struct({ presets: Schema.Array(Entry) }))
  const decodeResolution = Schema.decodeUnknownOption(
    Schema.Struct({
      preset: Schema.NullOr(Schema.Struct({ id: Schema.String })),
      selectedBy: Schema.Literals(['thread', 'default', 'opted-out', 'none']),
    }),
  )
  const State = Schema.Struct({
    presets: Schema.Array(Entry),
    current: Schema.NullOr(Schema.String),
    selectedBy: Schema.String,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })
  const failure = (error, action) => ({ error: `${error?.message ?? `The preset could not be ${action}`}. ${error?.hint ?? 'Retry, or use mao presets.'}` })
  const load = threadId =>
    Effect.match(Effect.all([api.invoke('agentPresets.list', {}), api.invoke('agentPresets.resolve', { threadId })]), {
      onSuccess: ([list, resolution]) => {
        const listed = decodeList(list)
        const resolved = decodeResolution(resolution)
        if (listed._tag === 'None' || resolved._tag === 'None') return { error: 'The presets had an unexpected shape; reload the page.' }
        return { presets: listed.value.presets, current: resolved.value.preset?.id ?? null, selectedBy: resolved.value.selectedBy }
      },
      onFailure: error => failure(error, 'read'),
    })
  const save = (threadId, preset) =>
    Effect.match(api.invoke('agentPresets.set', { threadId, preset }), { onSuccess: () => ({}), onFailure: error => failure(error, 'saved') })
  return { Entry, State, load, save }
}

const initial = { presets: [], current: null, selectedBy: 'none', busy: true, error: null }

const effectUi = api => {
  const { Schema, Effect } = api
  const { Entry, State, load, save } = presets(api)
  const Message = api.ui.UiSchema.TaggedEnum({
    Loaded: { presets: Schema.Array(Entry), current: Schema.NullOr(Schema.String), selectedBy: Schema.String },
    Picked: { value: Schema.String },
    Saved: {},
    Failed: { error: Schema.String },
  })
  const Events = api.ui.UiSchema.TaggedEnum({})

  class Load extends api.ui.Command.Service()('agent-presets/Load', { args: {}, success: Message }) {}
  class Save extends api.ui.Command.Service()('agent-presets/Save', { args: { preset: Schema.String }, success: Message }) {}
  const services = [
    Load.toLayer(
      Effect.succeed(() =>
        api.params.use(params =>
          Effect.map(load(params.threadId ?? ''), read =>
            'error' in read
              ? Message.Failed({ error: read.error })
              : Message.Loaded({ presets: read.presets, current: read.current, selectedBy: read.selectedBy }),
          ),
        ),
      ),
    ),
    Save.toLayer(
      Effect.succeed(({ preset }) =>
        api.params.use(params =>
          Effect.map(save(params.threadId ?? '', preset), saved => ('error' in saved ? Message.Failed({ error: saved.error }) : Message.Saved())),
        ),
      ),
    ),
  ]

  const View = api.html.Html.component({ name: 'PresetPicker', model: State, message: Message, events: Events }).make({
    init: $ => $.set(initial).run(Load.make()),
    update: {
      Loaded: ($, { presets: listed, current, selectedBy }) => $.evolve({ presets: listed, current, selectedBy, busy: false, error: null }),
      Picked: ($, { value }) => $.evolve({ busy: true }).run(Save.make({ preset: value })),
      Saved: $ => $.run(Load.make()),
      Failed: ($, { error }) => $.evolve({ busy: false, error }),
    },
    view: (h, state) =>
      h.span
        .attr('data-agent-preset', state.current ?? 'none')
        .style(rootStyle)
        .children(
          h.select
            .attr('aria-label', 'Agent preset for the next turn')
            .attr('title', titleOf(state))
            .disabled(state.busy)
            .on('change', ({ value }) => Message.Picked({ value }))
            .style(selectStyle)
            .children(
              h.option
                .attr('value', inherit)
                .selected(choiceOf(state) === inherit)
                .children(defaultLabel(state)),
              h.option
                .attr('value', none)
                .selected(choiceOf(state) === none)
                .children('No preset'),
              ...state.presets.map(preset =>
                h.option
                  .key(preset.id)
                  .attr('value', preset.id)
                  .selected(preset.id === choiceOf(state))
                  .attr('title', preset.description)
                  .children(preset.name),
              ),
            ),
          ...(state.error === null ? [] : [h.span.attr('role', 'alert').style(alertStyle).children('!')]),
        ),
  })
  return { component: View.pipe(api.ui.Component.provide(services)), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const { Entry, State, load, save } = presets(api)
  const Input = Schema.Struct({ threadId: Schema.String })
  const Message = api.defineMessageUnion({
    Loaded: { presets: Schema.Array(Entry), current: Schema.NullOr(Schema.String), selectedBy: Schema.String },
    Picked: { value: Schema.String },
    Saved: {},
    Failed: { error: Schema.String },
  })

  const Load = api.Command.define('AgentPresetsLoad', {
    args: { threadId: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ threadId }) =>
      Effect.map(load(threadId), read =>
        'error' in read ? Message.Failed({ error: read.error }) : Message.Loaded({ presets: read.presets, current: read.current, selectedBy: read.selectedBy }),
      ),
  })

  const Save = api.Command.define('AgentPresetsSave', {
    args: { threadId: Schema.String, preset: Schema.String },
    messages: [Message.Saved, Message.Failed],
    execute: ({ threadId, preset }) =>
      Effect.map(save(threadId, preset), saved => ('error' in saved ? Message.Failed({ error: saved.error }) : Message.Saved())),
  })

  const view = api.defineView((state, _input, h) =>
    h.span(
      [h.DataAttribute('agent-preset', state.current ?? 'none'), h.Style(rootStyle)],
      [
        h.select(
          [
            h.AriaLabel('Agent preset for the next turn'),
            h.Title(titleOf(state)),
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
        state.error === null ? null : h.span([h.Role('alert'), h.Style(alertStyle)], ['!']),
      ],
    ),
  )

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [initial, [Load({ threadId: input.threadId })]],
    update: (state, message, input) => {
      switch (message._tag) {
        case 'Loaded':
          return { model: { ...state, presets: message.presets, current: message.current, selectedBy: message.selectedBy, busy: false, error: null } }
        case 'Picked':
          return { model: { ...state, busy: true }, commands: [Save({ threadId: input.threadId, preset: message.value })] }
        case 'Saved':
          return { model: state, commands: [Load({ threadId: input.threadId })] }
        case 'Failed':
          return { model: { ...state, busy: false, error: message.error } }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
