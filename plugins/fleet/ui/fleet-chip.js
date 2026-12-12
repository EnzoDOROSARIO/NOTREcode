// "2/3 hosts · 1 paused" in the status bar: how much of the fleet is connected, and whether a person paused any of it, the
// way Tailscale's menu bar counts machines. A press opens the Fleet panel. A home with no host yet, a caller the read is
// refused to, or a server that hosts no coordinator renders nothing and stops asking.
export default api => effectUi(api)

const pollMillis = 10_000
const retryMillis = 30_000

const effectUi = api => {
  const { Schema, Effect } = api
  const Host = Schema.Struct({ id: Schema.String, connected: Schema.Boolean, paused: Schema.Boolean, status: Schema.String })
  const decode = Schema.decodeUnknownOption(Schema.Struct({ hosts: Schema.Array(Host) }))
  const State = Schema.Struct({ hosts: Schema.NullOr(Schema.Array(Host)), blocked: Schema.Boolean })
  const Message = api.ui.UiSchema.TaggedEnum({ Seen: { hosts: Schema.Array(Host) }, Failed: { blocked: Schema.Boolean }, Opened: {} })
  const Events = api.ui.UiSchema.TaggedEnum({ OpenPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.Json) } })

  /** Denied or not served: this page will never read the fleet, so the chip stays away instead of retrying. */
  const blockedBy = error => typeof error === 'object' && error !== null && '_tag' in error && ['OperationDenied', 'UnknownOperation'].includes(error._tag)
  class Poll extends api.ui.Command.Service()('fleet/ChipPoll', { args: { delayMillis: Schema.Number }, success: Message }) {}
  const services = [
    Poll.toLayer(
      Effect.succeed(({ delayMillis }) =>
        Effect.andThen(
          Effect.sleep(delayMillis),
          Effect.match(api.invoke('fleet.hosts', {}), {
            onSuccess: output => {
              const decoded = decode(output)
              return decoded._tag === 'Some' ? Message.Seen({ hosts: decoded.value.hosts }) : Message.Failed({ blocked: false })
            },
            onFailure: error => Message.Failed({ blocked: blockedBy(error) }),
          }),
        ),
      ),
    ),
  ]

  const summaryOf = hosts => {
    const connected = hosts.filter(host => host.connected).length
    const paused = hosts.filter(host => host.paused).length
    return [`${connected}/${hosts.length} host${hosts.length === 1 ? '' : 's'}`, ...(paused === 0 ? [] : [`${paused} paused`])].join(' · ')
  }

  const chipStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    height: '20px',
    padding: '0 4px',
    border: '0',
    borderRadius: 'var(--notre-radius-sm, 4px)',
    background: 'transparent',
    color: 'var(--notre-color-fg-muted)',
    font: 'inherit',
    fontSize: '12px',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
  }

  const Chip = api.html.Html.component({ name: 'FleetChip', model: State, message: Message, events: Events }).make({
    init: $ => $.set({ hosts: null, blocked: false }).run(Poll.make({ delayMillis: 0 })),
    update: {
      Seen: ($, message) => $.set({ hosts: message.hosts, blocked: false }).run(Poll.make({ delayMillis: pollMillis })),
      Failed: ($, message) =>
        message.blocked ? $.set({ hosts: null, blocked: true }).run() : $.set({ ...$.model, hosts: null }).run(Poll.make({ delayMillis: retryMillis })),
      Opened: $ =>
        $.set($.model)
          .run()
          .emit(Events.OpenPanel({ kind: 'fleet.hosts', params: {} })),
    },
    view: (h, state) => {
      if (state.hosts === null || state.hosts.length === 0) return h.span.attr('data-fleet-chip', 'hidden')
      const summary = summaryOf(state.hosts)
      return h.button
        .attr('type', 'button')
        .attr('data-fleet-chip', 'shown')
        .attr('aria-label', `Fleet: ${summary}. Open the Fleet panel`)
        .attr('data-tip', state.hosts.map(host => `${host.id} · ${host.status}`).join('\n'))
        .on('click', Message.Opened())
        .style(chipStyle)
        .children(summary)
    },
  })

  return { component: Chip.pipe(api.ui.Component.provide(services)), events: Events }
}
