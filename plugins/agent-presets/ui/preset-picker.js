// The agent preset of a thread, picked in the composer's control row (thread.composer.start). The slot passes
// { threadId }; the choices come from agentPresets.list, the current one from agentPresets.resolve, and a pick calls
// agentPresets.set, which applies from the thread's next turn. "Agent: default" follows the installation default
// (`inherit`), "Agent: plain" opts the thread out of it (`none`). A new thread has no id to set a preset on yet, so the
// control waits for its first message.
export default api => effectUi(api)

const inherit = 'inherit'
const none = 'none'

/** The select's value: the thread's own preset, its opt-out, or following the default. */
const choiceOf = state => (state.selectedBy === 'thread' ? (state.current ?? inherit) : state.selectedBy === 'opted-out' ? none : inherit)
const defaultLabel = state => (state.selectedBy === 'default' && state.current !== null ? `Agent: default (${state.current})` : 'Agent: default')
const titleOf = state => state.error ?? (state.current === null ? 'No agent preset' : `Agent preset: ${state.current} (${state.selectedBy})`)

// A quiet control in the composer row, like the model chip: no outline, muted until hovered.
const selectStyle = {
  maxWidth: 'min(200px, 28vw)',
  padding: '0 8px',
  border: '0',
  borderRadius: '8px',
  background: 'transparent',
  color: 'var(--mao-color-fg-muted)',
  font: 'inherit',
  fontSize: '13px',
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
    threadId: Schema.String,
    presets: Schema.Array(Entry),
    current: Schema.NullOr(Schema.String),
    selectedBy: Schema.String,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })
  const failure = (error, action) => ({ error: `${error?.message ?? `The preset could not be ${action}`}. ${error?.hint ?? 'Retry, or use mao presets.'}` })
  const load = threadId =>
    threadId === ''
      ? Effect.succeed({ threadId, presets: [], current: null, selectedBy: 'none' })
      : Effect.match(Effect.all([api.invoke('agentPresets.list', {}), api.invoke('agentPresets.resolve', { threadId })]), {
          onSuccess: ([list, resolution]) => {
            const listed = decodeList(list)
            const resolved = decodeResolution(resolution)
            if (listed._tag === 'None' || resolved._tag === 'None') return { error: 'The presets had an unexpected shape; reload the page.' }
            return { threadId, presets: listed.value.presets, current: resolved.value.preset?.id ?? null, selectedBy: resolved.value.selectedBy }
          },
          onFailure: error => failure(error, 'read'),
        })
  const save = (threadId, preset) =>
    Effect.match(api.invoke('agentPresets.set', { threadId, preset }), { onSuccess: () => ({}), onFailure: error => failure(error, 'saved') })
  return { Entry, State, load, save }
}

const initial = { threadId: '', presets: [], current: null, selectedBy: 'none', busy: true, error: null }

const effectUi = api => {
  const { Schema, Effect } = api
  const { Entry, State, load, save } = presets(api)
  const Message = api.ui.UiSchema.TaggedEnum({
    Loaded: { threadId: Schema.String, presets: Schema.Array(Entry), current: Schema.NullOr(Schema.String), selectedBy: Schema.String },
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
              : Message.Loaded({ threadId: read.threadId, presets: read.presets, current: read.current, selectedBy: read.selectedBy }),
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
      Loaded: ($, { threadId, presets: listed, current, selectedBy }) => $.evolve({ threadId, presets: listed, current, selectedBy, busy: false, error: null }),
      Picked: ($, { value }) => $.evolve({ busy: true }).run(Save.make({ preset: value })),
      Saved: $ => $.run(Load.make()),
      Failed: ($, { error }) => $.evolve({ busy: false, error }),
    },
    view: (h, state) =>
      state.threadId === ''
        ? h.span
        : h.span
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
                    .children('Agent: plain'),
                  ...state.presets.map(preset =>
                    h.option
                      .key(preset.id)
                      .attr('value', preset.id)
                      .selected(preset.id === choiceOf(state))
                      .attr('title', preset.description)
                      .children(`Agent: ${preset.name}`),
                  ),
                ),
              ...(state.error === null ? [] : [h.span.attr('role', 'alert').style(alertStyle).children('!')]),
            ),
  })
  return { component: View.pipe(api.ui.Component.provide(services)), events: Events }
}
