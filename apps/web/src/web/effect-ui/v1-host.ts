import { Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { type Body, hosted } from '@maocode/docklayout'
import type { PluginUiApi } from '@maocode/docklayout/sources'
import { Effect, Option, Schema } from 'effect'
import { Command, Mount as FoldkitMount, Runtime } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'

/**
 * The v1 plugin UI host for the deprecation window (`plans/work/effect-ui-phase4.md` §2): a third-party `Module` that
 * still answers `api.hosted({...})` keeps drawing once the page itself is Effect UI. This module is the only place
 * that loads Foldkit, and the page imports it lazily, for a v1 module only: a page whose plugins are all on v2 never
 * downloads it. Each v1 body runs as its own small Foldkit program inside an Effect UI component, and the panel
 * requests it makes (`OpenPanel`) come out as that component's events. Its removal is a `DEFERRED` row in
 * `plans/31-deferred.md`.
 */

/** The v1 namespaces a module's factory draws with, on top of what both API versions share. */
export const v1Api = (shared: Pick<PluginUiApi, 'Schema' | 'Effect' | 'Option' | 'invoke' | 'toast'>): PluginUiApi => ({
  ...shared,
  defineView,
  defineMessageUnion,
  Command,
  Mount: FoldkitMount,
  hosted: body => hosted(body),
})

const HostMessage = defineMessageUnion({ Got: { message: Schema.Unknown } })
type HostMessage = typeof HostMessage.Type

/** Runs one v1 body in `element` until the mount's scope closes: its State lives inside its own Foldkit program. */
const runBody = (options: { readonly body: Body<never>; readonly input: unknown; readonly slotId: string; readonly element: HTMLElement }) => {
  // Foldkit draws over its container, so it gets one of its own inside the host's element; it keys a program's
  // preserved Model by that container's id.
  const container = document.createElement('div')
  container.id = `v1-body-${options.slotId}`
  options.element.append(container)
  const wrap = (commands: ReadonlyArray<Command.Command<unknown, never, never>>) => Command.mapMessages(commands, message => HostMessage.Got({ message }))
  return Option.match(options.body.init(options.input), {
    onNone: () => Effect.void,
    onSome: first =>
      Runtime.makeElement({
        Model: Schema.Unknown,
        init: () => ({ model: first.state, commands: wrap(first.commands) }),
        update: (state, message: HostMessage) =>
          Option.match(options.body.update(state, message.message, options.input), {
            onNone: () => ({ model: state }),
            onSome: next => ({ model: next.state, commands: wrap(next.commands) }),
          }),
        view: (state, h) =>
          options.body.view({ state, input: options.input, slotId: options.slotId, h, wrap: message => HostMessage.Got({ message }) }) ?? h.div([], []),
        container,
      }).start(),
  })
}

/** A v1 body asks the layout for nothing: its own Commands call the kernel. */
const V1Events = UiSchema.TaggedEnum({ Never: { never: Schema.Never } })

const isBody = (value: unknown): value is Body<never> => typeof value === 'object' && value !== null && 'init' in value && 'update' in value && 'view' in value
const BodyArg = Schema.declare(isBody)

/** The body's program, for as long as its element is on the page: closing the mount's scope stops it. */
const RunBody = Mount.make('V1Body', { args: { body: BodyArg, input: Schema.Unknown, slotId: Schema.String } }, (node: HTMLElement, args) =>
  runBody({ body: args.body, input: args.input, slotId: args.slotId, element: node }).pipe(Effect.as(Component.noop)),
)

/**
 * A v1 body as an Effect UI component (`{ component, events }`, the shape a v2 module answers with): an element whose
 * mount runs the body's Foldkit program. The component holds no state of its own.
 */
export const hostV1 = (body: Body<never>) => ({
  component: Html.component({
    name: 'V1Body',
    props: Schema.Struct({
      /** The panel's params, or the slot item's input: what the body's `Input` Schema decodes. */
      input: Schema.Unknown,
      slotId: Schema.String,
    }),
    model: Schema.Struct({}),
    message: UiSchema.TaggedEnum({ Ran: {} }),
    events: V1Events,
  }).make({
    init: () => ({}),
    update: { Ran: $ => $ },
    view: h =>
      h.div.attr('data-v1-body', h.props.slotId).onMount(RunBody({ body, input: h.props.input, slotId: h.props.slotId }).pipe(Mount.map(() => Component.noop))),
  }),
  events: V1Events,
})
