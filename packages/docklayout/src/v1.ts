import { Effect, Option, Schema } from 'effect'
import { Command, Mount } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { type UiContribution, uiModule, UiModuleUnavailable } from './contracts.ts'
import type { Invoke } from './store.ts'
import { PluginUi } from './ui/sources.ts'

/**
 * The v1 plugin UI API, kept for the deprecation window (`plans/work/effect-ui-phase4.md` §2): a `Module` that does not
 * declare `version: 2` receives this API and answers `api.hosted({...})`, a Foldkit body the page's v1 host draws. Only
 * the v1 host and the tests of v1 modules import this module, so Foldkit never reaches a page whose plugins are all on
 * v2. Its removal is a `DEFERRED` row in `plans/31-deferred.md`.
 */

/** What a hosted body's `render` is given: its checked State and decoded Input, and how to place itself. */
export interface RenderOptions<State, Message, Input, ParentMessage> {
  readonly state: State
  readonly input: Input
  readonly slotId: string
  readonly h: HtmlBuilder<ParentMessage>
  readonly wrap: (message: Message) => ParentMessage
}

/**
 * A body the v1 host runs: its own State per instance, its Messages, `update` and view. `Input` is the instance's params
 * (a panel) or what the slot passes (a slot item). `render` places the view with `h.submodel`
 * (`options.h.submodel({ slotId, view, model: state, viewInputs: input, toParentMessage: wrap })`), so its Messages
 * route back to this body.
 */
export interface HostedBody<State, Message, Input, R = never> {
  readonly State: Schema.Codec<State, unknown>
  readonly Message: Schema.Codec<Message, unknown>
  readonly Input: Schema.Codec<Input, unknown>
  /** A fresh instance's State, or `[state, commands]` to start it with Commands (load its data through `invoke`). */
  readonly init: (input: Input) => State | readonly [State, ReadonlyArray<Command.Command<Message, never, R>>]
  readonly update: (
    state: State,
    message: Message,
    input: Input,
  ) => { readonly model: State; readonly commands?: ReadonlyArray<Command.Command<Message, never, R>> }
  readonly render: <ParentMessage>(options: RenderOptions<State, Message, Input, ParentMessage>) => Html
}

/** A hosted body with its types closed over, so the host runs bodies of different modules without casts. */
export interface V1Body<R> {
  /** A fresh instance's State and the Commands it starts with (a module loading its data), run once when it is first drawn. */
  readonly init: (input: unknown) => Option.Option<{ readonly state: unknown; readonly commands: ReadonlyArray<Command.Command<unknown, never, R>> }>
  readonly decodeState: (stored: unknown) => Option.Option<unknown>
  readonly encodeState: (state: unknown) => Option.Option<Schema.Json>
  readonly update: (
    state: unknown,
    message: unknown,
    input: unknown,
  ) => Option.Option<{ readonly state: unknown; readonly commands: ReadonlyArray<Command.Command<unknown, never, R>> }>
  readonly view: <ParentMessage>(options: {
    readonly state: unknown
    readonly input: unknown
    readonly slotId: string
    readonly h: HtmlBuilder<ParentMessage>
    readonly wrap: (message: unknown) => ParentMessage
  }) => Html
}

/** Closes a typed body over its Schemas: every value crossing into it is checked, so a stale or foreign value is refused, not trusted. */
const hosted = <State, Message, Input, R = never>(body: HostedBody<State, Message, Input, R>): V1Body<R> => {
  const isState = Schema.is(body.State)
  const isMessage = Schema.is(body.Message)
  const decodeInput = Schema.decodeUnknownOption(body.Input)
  const decodeState = Schema.decodeUnknownOption(body.State)
  const encodeState = Schema.encodeUnknownOption(body.State)
  const isJson = Schema.is(Schema.Json)
  return {
    init: input =>
      Option.flatMap(decodeInput(input), decoded => {
        const started = body.init(decoded)
        if (isState(started)) return Option.some({ state: started, commands: [] })
        if (Array.isArray(started) && started.length === 2 && isState(started[0]) && Array.isArray(started[1]))
          return Option.some({ state: started[0], commands: started[1] })
        return Option.none()
      }),
    decodeState,
    encodeState: state => Option.filter(encodeState(state), isJson),
    update: (state, message, input) => {
      if (!isState(state) || !isMessage(message)) return Option.none()
      return Option.map(decodeInput(input), decoded => {
        const next = body.update(state, message, decoded)
        return { state: next.model, commands: next.commands ?? [] }
      })
    },
    view: options => {
      const input = decodeInput(options.input)
      if (!isState(options.state) || Option.isNone(input)) return null
      return body.render({ state: options.state, input: input.value, slotId: options.slotId, h: options.h, wrap: options.wrap })
    },
  }
}

/** What a v1 module's default export receives. */
export interface PluginUiApi {
  readonly Schema: typeof Schema
  readonly Effect: typeof Effect
  readonly Option: typeof Option
  readonly defineView: typeof defineView
  readonly defineMessageUnion: typeof defineMessageUnion
  /** Foldkit's Commands (`Command.define`): what `update` and `init` return to call `invoke` and get a Message back. */
  readonly Command: typeof Command
  /** Foldkit's Mounts (`Mount.define`, `h.OnMount`): work that starts each time an element is on the page. */
  readonly Mount: typeof Mount
  readonly hosted: <State, Message, Input>(body: HostedBody<State, Message, Input>) => V1Body<never>
  /** Calls a kernel operation by id; the server decodes the input and checks exposure and grants as for any client. */
  readonly invoke: (operation: string, input: Schema.Json) => Effect.Effect<Schema.Json, unknown>
  /** Says something happened, without opening a panel: the shell's one toast (`role=status`, five seconds). */
  readonly toast: (input: { readonly message: string }) => void
}

/** The v1 API: what both API versions share, plus the Foldkit namespaces a v1 module draws with. */
const v1Api = (shared: Pick<PluginUiApi, 'Schema' | 'Effect' | 'Option' | 'invoke' | 'toast'>): PluginUiApi => ({
  ...shared,
  defineView,
  defineMessageUnion,
  Command,
  Mount,
  hosted: body => hosted(body),
})

const isV1Body = (value: unknown): value is V1Body<never> =>
  typeof value === 'object' &&
  value !== null &&
  'init' in value &&
  'update' in value &&
  'view' in value &&
  typeof value.init === 'function' &&
  typeof value.update === 'function' &&
  typeof value.view === 'function'

const dataUrl = (source: string) => {
  let binary = ''
  for (const byte of new TextEncoder().encode(source)) binary += String.fromCharCode(byte)
  return `data:text/javascript;base64,${btoa(binary)}`
}

/**
 * A plugin's `Module` entry read through `ui.module` and imported on the v1 API, whatever version it declares: the hosted
 * body the v1 host would draw, for a test that drives a module's v1 answer without a page.
 */
const loadV1Body = (options: {
  readonly entries: ReadonlyArray<UiContribution>
  readonly id: string
  readonly invoke: Invoke
  readonly invokeById?: (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>
  readonly toast?: (input: { readonly message: string }) => void
}): Effect.Effect<V1Body<never>, unknown> =>
  Effect.gen(function* () {
    const entry = options.entries.find(candidate => candidate.id === options.id)
    if (entry === undefined || entry.source._tag !== 'Module')
      return yield* new UiModuleUnavailable({ message: `${options.id} is not a module entry`, hint: 'Contribute it with a `Module` source.' })
    const file = yield* options.invoke(uiModule, { plugin: entry.plugin, path: entry.source.path })
    const module: unknown = yield* Effect.promise(() => import(/* @vite-ignore */ dataUrl(file.source)))
    if (typeof module !== 'object' || module === null || !('default' in module) || typeof module.default !== 'function')
      return yield* new UiModuleUnavailable({ message: `${options.id} has no default export`, hint: 'Export a default function that takes the plugin UI API.' })
    const answer: unknown = module.default(v1Api(PluginUi.sharedApi(options)))
    if (isV1Body(answer)) return answer
    return yield* new UiModuleUnavailable({
      message: `${options.id} did not answer api.hosted({...}) on the v1 API`,
      hint: 'Return api.hosted({...}) when api.version is not 2.',
    })
  })

/** The v1 plugin UI API: closing a body over its Schemas, the API a v1 module receives, and a module's body read headless. */
export class PluginUiV1 {
  static readonly hosted = hosted
  static readonly api = v1Api
  static readonly load = loadV1Body
}
