import type { Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { Mount } from 'foldkit'
import type { MountAction } from 'foldkit/mount'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { hosted, Params } from '@maocode/docklayout'
import { Deferred, Effect, Layer, Option, Queue, Schema, type Scope, Stream } from 'effect'
import { css } from '../design/css.ts'
import { PluginUrl } from '@maocode/web-plugin/url'
import { type IslandEvents, type IslandModule, IslandParams, mountIsland } from '../effect-ui/island.ts'
import { PageUrl } from '../url-state.ts'
import type { IslandEntry } from '../effect-ui/islands.ts'
import { islands } from '../effect-ui/islands.ts'
import { KernelClient, pageClient } from '../kernel-client.ts'
import { type IslandHostOut, type IslandPanelInputs, Message, type Model, OpenedPanel } from './island-host.ts'

/** A panel's params as its view reads them: ids and names, so a stored JSON value becomes its text. */
const paramsText = (params: Params): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(params).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]))

/**
 * Loads the page's connection and the island's component, then mounts it with its panel's params: what a registry
 * panel's Mount runs.
 */
const mountEntry = (options: {
  readonly load: IslandEntry['load']
  readonly params: Readonly<Record<string, string>>
  readonly element: Element
  readonly onEvent: (event: IslandEvents) => void
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    const client = yield* Deferred.await(pageClient)
    const { component, events } = yield* Effect.promise(options.load)
    yield* mountIsland({
      component,
      events,
      props: {},
      element: options.element,
      layer: Layer.merge(Layer.succeed(KernelClient, KernelClient.of(client)), Layer.succeed(IslandParams, options.params)),
      onEvent: options.onEvent,
    })
  })

/** A registry panel's Mount: `islandMount`, with its panel's params as Mount args so each instance reads its own. */
const islandMountWithParams = (name: string, load: IslandEntry['load']) =>
  Mount.defineStream(name, {
    args: { params: Params },
    messages: [Message.OpenPanel],
    execute: ({ element, params }) =>
      Stream.callback<typeof Message.OpenPanel.Type>(queue =>
        Effect.gen(function* () {
          yield* mountEntry({
            load,
            params: paramsText(params),
            element,
            onEvent: event => Queue.offerUnsafe(queue, Message.OpenPanel({ kind: event.kind, params: event.params })),
          })
          return yield* Effect.never
        }),
      ),
  })

/** One Mount per island: its args carry the panel's params, and its action stays the same across draws. */
const mounts = new Map<string, (params: Params) => MountAction<Message>>()
const mountFor = (entry: IslandEntry) => {
  const known = mounts.get(entry.id)
  if (known !== undefined) return known
  const mount = islandMountWithParams(`Island:${entry.id}`, entry.load)
  const action = (params: Params) => mount({ params })
  mounts.set(entry.id, action)
  return action
}

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, IslandHostOut, KernelClient>>(message, {
    OpenPanel: ({ kind, params }) => ({ model, outMessage: OpenedPanel.make({ kind, params }) }),
    Loaded: () => ({ model }),
  })

const view = defineView<Model, Message, IslandPanelInputs>((_model, inputs, h: HtmlBuilder<Message>) => {
  const entry = islands.find(candidate => candidate.id === inputs.id)
  // An id with no registry entry draws nothing rather than another island: the shell only passes registered ids.
  if (entry === undefined) return h.div([h.Id(`island-${inputs.id}`)], [])
  return h.div([h.Id(`island-${entry.id}`), h.Key(entry.id), h.OnMount(mountFor(entry)(inputs.params))], [])
})

export const body: Bundle.Body<Model, Message, void, IslandHostOut, KernelClient, IslandPanelInputs> = { update, view }

const panelPadding = css.class({ boxSizing: 'border-box', height: '100%', overflowY: 'auto', padding: 3, phone: { padding: 2 } })
const decodeMessage = Schema.decodeUnknownOption(Message)

export const hostedIsland = (options: {
  readonly id: string
  readonly panel: boolean
  readonly island: IslandModule<IslandEvents, KernelClient | IslandParams>
}) => {
  // The URL parameters the island declares (`IslandModule.urlParams`), decoded here so the page's entry chunk carries
  // neither the plugin helper nor the names a plugin owns; the island reads them with its panel params.
  const declared = options.island.urlParams
  const urlParams = declared === undefined ? {} : PluginUrl.read({ plugin: options.id, params: declared, search: PageUrl.search() })
  const mount = islandMountWithParams(`PluginIsland:${options.id}`, () => Promise.resolve(options.island))
  const islandView = defineView<Model, Message, Params>((_model, params, h) =>
    h.div([h.OnMount(mount({ params: { ...urlParams, ...params } })), ...(options.panel ? [h.Class(panelPadding)] : [])], []),
  )
  const adapter = hosted({
    State: Schema.Struct({}),
    Message,
    Input: Params,
    init: () => ({}),
    update: model => ({ model }),
    render: render =>
      render.h.submodel({ slotId: render.slotId, view: islandView, model: render.state, viewInputs: render.input, toParentMessage: render.wrap }),
  })
  return {
    ...adapter,
    panelRequest: (message: Schema.Json) =>
      Schema.is(Schema.Json)(message)
        ? Option.match(decodeMessage(message), {
            onNone: () => undefined,
            onSome: decoded => (decoded._tag === 'OpenPanel' ? { kind: decoded.kind, params: decoded.params } : undefined),
          })
        : undefined,
  }
}
