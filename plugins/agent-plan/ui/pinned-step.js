// The pinned step in the thread header, ported from @dshfiles/agent-plan's plan-pin and plan-card (MIT, React) as a
// Foldkit module: "Step 2 of 3 · Fix the bug · 12s", opening the whole plan with a glyph and a duration per step.
// The slot passes { threadId }; the plan comes from todos.get through the plugin UI API, loaded when the chip starts
// and again each time it opens.
export default api => {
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
      Effect.match(api.invoke('todos.get', { threadId }), {
        onSuccess: output => {
          const plan = decodePlan(output)
          return plan._tag === 'Some' ? Message.Loaded({ plan: plan.value }) : Message.Failed({ error: 'The plan had an unexpected shape; reload the page.' })
        },
        onFailure: error => Message.Failed({ error: `${error?.message ?? 'The plan could not be read'}. Retry by opening the plan again.` }),
      }),
  })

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

  const view = api.defineView((state, _input, h) => {
    // Nothing to pin: no plan yet, or every step is done and the panel is closed.
    if (state.plan !== null && (state.plan.total === 0 || (state.plan.done && !state.open)) && state.error === null)
      return h.span([h.DataAttribute('agent-plan', 'empty')], [])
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
