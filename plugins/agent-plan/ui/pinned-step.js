// The pinned step in the thread header, ported from @dshfiles/agent-plan's plan-pin and plan-card (MIT, React): "Step 2
// of 3 · Fix the bug · 12s", opening the whole plan with a glyph and a duration per step. The slot passes { threadId };
// the plan comes from todos.get through the plugin UI API, loaded when the chip starts and again each time it opens.
// An Effect UI component on a page with the plugin UI API v2, the Foldkit body on an older page.
export default api => (api.version === 2 ? effectUi(api) : foldkit(api))

/** The plan's shapes and its one read: `{ plan }`, or the error the chip shows as a retry. */
const plans = api => {
  const { Schema, Effect } = api
  const Status = Schema.Literals(['pending', 'in_progress', 'completed'])
  const Step = Schema.Struct({ content: Schema.String, status: Status, elapsedMs: Schema.NullOr(Schema.Number) })
  const Plan = Schema.Struct({
    label: Schema.String,
    total: Schema.Number,
    current: Schema.NullOr(Schema.Number),
    done: Schema.Boolean,
    steps: Schema.Array(Step),
  })
  const decodePlan = Schema.decodeUnknownOption(Plan)
  const State = Schema.Struct({ open: Schema.Boolean, plan: Schema.NullOr(Plan), error: Schema.NullOr(Schema.String) })
  const load = threadId =>
    Effect.match(api.invoke('todos.get', { threadId }), {
      onSuccess: output => {
        const plan = decodePlan(output)
        return plan._tag === 'Some' ? { plan: plan.value } : { error: 'The plan had an unexpected shape; reload the page.' }
      },
      onFailure: error => ({ error: `${error?.message ?? 'The plan could not be read'}. Retry by opening the plan again.` }),
    })
  return { Plan, State, load }
}

const duration = ms => {
  if (ms === null) return ''
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}
const glyph = { completed: '✓', in_progress: '●', pending: '○' }
const statusLabel = { completed: 'done', in_progress: 'in progress', pending: 'pending' }

const chipStyle = {
  minHeight: '44px',
  minWidth: '44px',
  maxWidth: 'min(320px, 60vw)',
  padding: '0 12px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '999px',
  background: 'var(--mao-color-bg)',
  color: 'var(--mao-color-fg)',
  font: 'inherit',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  cursor: 'pointer',
}
const listStyle = {
  position: 'absolute',
  zIndex: '10',
  right: '0',
  marginTop: '4px',
  width: 'min(360px, 92vw)',
  maxHeight: '60vh',
  overflow: 'auto',
  padding: '8px 12px',
  listStyle: 'none',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '8px',
  background: 'var(--mao-color-bg)',
  color: 'var(--mao-color-fg)',
}
const rowStyle = { display: 'flex', gap: '8px', alignItems: 'baseline', minHeight: '32px' }

const chipText = state => {
  // A failed read is a retry control, never a dead pill: clicking it loads the plan again (the title says why).
  if (state.error !== null) return 'Plan unavailable — retry'
  const plan = state.plan
  if (plan === null) return 'Plan…'
  const step = plan.current === null ? undefined : plan.steps[plan.current - 1]
  return [plan.label, step?.content, step === undefined ? '' : duration(step.elapsedMs)].filter(Boolean).join(' · ')
}
const chipTitle = state => (state.error === null ? chipText(state) : `${state.error} Click to retry.`)

/** Nothing to pin: no plan yet, or every step is done and the panel is closed. */
const hidden = state => state.plan !== null && (state.plan.total === 0 || (state.plan.done && !state.open)) && state.error === null

const effectUi = api => {
  const { Schema, Effect } = api
  const { Plan, State, load } = plans(api)
  const Message = api.ui.UiSchema.TaggedEnum({ Toggled: {}, Loaded: { plan: Plan }, Failed: { error: Schema.String } })
  const Events = api.ui.UiSchema.TaggedEnum({})

  class Load extends api.ui.Command.Service()('agent-plan/Load', { args: {}, success: Message }) {}
  const loader = Load.toLayer(
    Effect.succeed(() =>
      api.params.use(params =>
        Effect.map(load(params.threadId ?? ''), result =>
          'error' in result ? Message.Failed({ error: result.error }) : Message.Loaded({ plan: result.plan }),
        ),
      ),
    ),
  )

  const View = api.html.Html.component({ name: 'PinnedStep', model: State, message: Message, events: Events }).make({
    init: $ => $.set({ open: false, plan: null, error: null }).run(Load.make()),
    update: {
      Toggled: $ => ($.model.open ? $.evolve({ open: false }) : $.evolve({ open: true }).run(Load.make())),
      Loaded: ($, { plan }) => $.evolve({ plan, error: null }),
      Failed: ($, { error }) => $.evolve({ error }),
    },
    view: (h, state) => {
      if (hidden(state)) return h.span.attr('data-agent-plan', 'empty')
      const steps = state.plan?.steps ?? []
      return h.div
        .attr('data-agent-plan', 'pinned')
        .style({ position: 'relative', display: 'inline-block' })
        .children(
          h.button
            .attr('type', 'button')
            .attr('aria-expanded', state.open ? 'true' : 'false')
            .attr('aria-label', `Plan: ${chipText(state)}`)
            .attr('title', chipTitle(state))
            .on('click', Message.Toggled())
            .style(chipStyle)
            .children(chipText(state)),
          ...(state.open
            ? [
                h.ol
                  .attr('aria-label', 'Plan steps')
                  .style(listStyle)
                  .children(
                    ...(state.error === null ? [] : [h.li.attr('role', 'alert').children(state.error)]),
                    ...steps.map((step, index) =>
                      h.li
                        .key(String(index))
                        .attr('data-status', step.status)
                        .style(rowStyle)
                        .children(
                          h.span.attr('aria-label', statusLabel[step.status]).children(glyph[step.status]),
                          h.span.style({ flex: '1', textDecoration: step.status === 'completed' ? 'line-through' : 'none' }).children(step.content),
                          h.span.style({ color: 'var(--mao-color-fg-muted)' }).children(duration(step.elapsedMs)),
                        ),
                    ),
                  ),
              ]
            : []),
        )
    },
  })
  return { component: View.pipe(api.ui.Component.provide([loader])), events: Events }
}

const foldkit = api => {
  const { Schema, Effect } = api
  const { Plan, State, load } = plans(api)
  const Input = Schema.Struct({ threadId: Schema.String })
  const Message = api.defineMessageUnion({
    Toggled: {},
    Loaded: { plan: Plan },
    Failed: { error: Schema.String },
  })

  const Load = api.Command.define('AgentPlanLoad', {
    args: { threadId: Schema.String },
    messages: [Message.Loaded, Message.Failed],
    execute: ({ threadId }) =>
      Effect.map(load(threadId), result => ('error' in result ? Message.Failed({ error: result.error }) : Message.Loaded({ plan: result.plan }))),
  })

  const view = api.defineView((state, _input, h) => {
    if (hidden(state)) return h.span([h.DataAttribute('agent-plan', 'empty')], [])
    const steps = state.plan?.steps ?? []
    return h.div(
      [h.DataAttribute('agent-plan', 'pinned'), h.Style({ position: 'relative', display: 'inline-block' })],
      [
        h.button(
          [
            h.Type('button'),
            h.AriaExpanded(state.open),
            h.AriaLabel(`Plan: ${chipText(state)}`),
            h.Title(chipTitle(state)),
            h.OnClick(Message.Toggled()),
            h.Style(chipStyle),
          ],
          [chipText(state)],
        ),
        state.open
          ? h.ol(
              [h.AriaLabel('Plan steps'), h.Style(listStyle)],
              [
                ...(state.error === null ? [] : [h.li([h.Role('alert')], [state.error])]),
                ...steps.map(step =>
                  h.li(
                    [h.DataAttribute('status', step.status), h.Style(rowStyle)],
                    [
                      h.span([h.AriaLabel(statusLabel[step.status])], [glyph[step.status]]),
                      h.span([h.Style({ flex: '1', textDecoration: step.status === 'completed' ? 'line-through' : 'none' })], [step.content]),
                      h.span([h.Style({ color: 'var(--mao-color-fg-muted)' })], [duration(step.elapsedMs)]),
                    ],
                  ),
                ),
              ],
            )
          : null,
      ],
    )
  })

  return api.hosted({
    State,
    Message,
    Input,
    init: input => [{ open: false, plan: null, error: null }, [Load({ threadId: input.threadId })]],
    update: (state, message, input) => {
      switch (message._tag) {
        case 'Toggled':
          return state.open ? { model: { ...state, open: false } } : { model: { ...state, open: true }, commands: [Load({ threadId: input.threadId })] }
        case 'Loaded':
          return { model: { ...state, plan: message.plan, error: null } }
        case 'Failed':
          return { model: { ...state, error: message.error } }
      }
    },
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}
