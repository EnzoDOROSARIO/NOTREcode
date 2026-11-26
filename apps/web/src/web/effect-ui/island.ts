import { Command, Component, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { Context, Deferred, Effect, Layer, Queue, Schema, Scope, Stream } from 'effect'
import { Mount } from 'foldkit'
import type { ResultMessageSchemas } from 'foldkit/mount'
import { Params } from '@maocode/docklayout'
import { KernelClient, pageClient } from '../kernel-client.ts'

/**
 * An Effect UI component as a Foldkit island: the page stays Foldkit while one view of it is an Effect UI root of its
 * own. The two runtimes share nothing but this bridge — an island reads its data through kernel operations and reports
 * upward through events, which `mountIsland` hands to the page as a callback (`plans/30-effect-ui.md`).
 */

/**
 * The panel's params, as the view reads them: a root's props are fixed at mount, so a view of one thread reads its
 * `threadId` here rather than through props (`plans/30-effect-ui.md`, phase 1). `{}` for a Settings section.
 */
export class IslandParams extends Context.Service<IslandParams, Readonly<Record<string, string>>>()('maocode/web/IslandParams') {}

/** What an island tells the page: open a panel, the one navigation a leaf view takes itself. */
export const IslandEvents = UiSchema.TaggedEnum({ OpenPanel: { kind: Schema.String, params: Params } })
export type IslandEvents = typeof IslandEvents.Type

export interface MountIslandOptions<Props, Events, R> {
  /** The component to mount: a root, so it must have events and props of its own rather than a parent's. */
  readonly component: Component.Mountable<Props, Events, R, never>
  /** The component's own events schema: every event it emits reaches `onEvent` typed, never as an opaque value. */
  readonly events: Schema.Codec<Events>
  readonly props: Props
  readonly element: Element
  /** What the component requires: the page's connection, and the panel's params for a view that names one. */
  readonly layer: Layer.Layer<R>
  readonly onEvent: (event: Events) => void
}

/**
 * Mounts an Effect UI component into `element` for the life of the caller's Scope, and forwards its events to
 * `onEvent`. A component has no outward channel of its own (its events stop at `onEmit`), so the mount wraps it in a
 * one-message host whose update runs a Command that calls `onEvent`.
 */
export const mountIsland = <Props, Events, R>(options: MountIslandOptions<Props, Events, R>): Effect.Effect<void, never, Scope.Scope> => {
  const IslandMessage = UiSchema.TaggedEnum({ Emitted: { event: options.events } })
  const ForwardEvent = Command.make('ForwardIslandEvent', { args: { event: options.events } }, ({ event }) =>
    Effect.sync(() => options.onEvent(event)).pipe(Effect.as(Component.noop)),
  )
  const Island = Html.component({
    name: 'Island',
    model: Schema.Struct({}),
    message: IslandMessage,
  }).make({
    init: () => ({}),
    update: { Emitted: ($, { event }) => $.run(ForwardEvent.make({ event })) },
    view: h => options.component(h, { props: options.props, onEmit: event => IslandMessage.Emitted({ event }) }),
  })
  return BrowserHost.mountEffect(Island, {}, options.element, { head: false }).pipe(Effect.provide(options.layer), Effect.asVoid)
}

/** What a component module exports for its island: the component and its events schema, side by side. */
export interface IslandModule<Events, R = KernelClient> {
  readonly component: Component.Mountable<{}, Events, R, never>
  readonly events: Schema.Codec<Events>
}

interface IslandMountOptions<Messages extends readonly [Schema.Top, ...ReadonlyArray<Schema.Top>], Events> {
  /** The page messages an island event becomes: the Mount's own message list. */
  readonly messages: ResultMessageSchemas<Messages>
  readonly load: () => Promise<IslandModule<Events>>
  readonly toMessage: (event: Events) => Schema.Schema.Type<Messages[number]>
}

/** The page's connection as the service the mounted component requires, resolved once the page connected. */
const islandLayer = (client: Context.Service.Shape<typeof KernelClient>) => Layer.succeed(KernelClient, KernelClient.of(client))

/**
 * A Foldkit Mount that hosts an Effect UI island: the component module (Effect UI, lazily) and the page's connection
 * load here, on the first render of the element that declares the mount, and its events reach the page's update.
 */
export const islandMount = <const Name extends string, Messages extends readonly [Schema.Top, ...ReadonlyArray<Schema.Top>], Events>(
  name: Name,
  options: IslandMountOptions<Messages, Events>,
) =>
  Mount.defineStream(name, {
    messages: options.messages,
    execute: ({ element }) =>
      Stream.callback<Schema.Schema.Type<Messages[number]>>(queue =>
        Effect.gen(function* () {
          const client = yield* Deferred.await(pageClient)
          const { component, events } = yield* Effect.promise(options.load)
          yield* mountIsland({
            component,
            events,
            props: {},
            element,
            layer: islandLayer(client),
            onEvent: event => Queue.offerUnsafe(queue, options.toMessage(event)),
          })
          return yield* Effect.never
        }),
      ),
  })
