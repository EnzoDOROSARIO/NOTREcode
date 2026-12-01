import { type Component, UiSchema } from '@effect/ui'
import { Context, Effect, Option, Schema } from 'effect'
import type { KernelClient } from './client.ts'

/** The parameters the host supplies to this instance, as text. */
export class IslandParams extends Context.Service<IslandParams, Readonly<Record<string, string>>>()('maocode/web/IslandParams') {}

/**
 * A panel opened without a parameter its island reads: the host handed it `{}` (a link, a restored layout, an OpenPanel
 * event naming no thread), so the island has nothing to read and says so instead of querying an empty id.
 */
export class IslandParamsInvalid extends Schema.TaggedError<IslandParamsInvalid>()('maocode/web/IslandParamsInvalid', {
  /** The parameter that is missing, as the island's Schema names it. */
  param: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * The parameter every thread-scoped island names: the thread whose panel this is. A host draws a panel with the
 * parameters of the thing it belongs to (`apps/web/src/web/shell/children.ts`), so a panel opened on its own has none.
 */
export const ThreadId = Schema.NonEmptyString.annotate({ description: 'The thread whose panel this is.' })

/** The name of the first parameter `params` leaves out or empties, or the first the Schema declares when all are set. */
const unreadParam = <Fields extends Schema.Struct.Fields>(schema: Schema.Struct<Fields>, params: Readonly<Record<string, string>>): string =>
  Object.keys(schema.fields).find(name => (params[name] ?? '') === '') ?? Object.keys(schema.fields)[0] ?? ''

/** A panel's params Schema: the struct an island declares, and one that decodes text without asking for services. */
type ParamsSchema<Fields extends Schema.Struct.Fields> = Schema.Struct<Fields> &
  Schema.Codec<Schema.Struct<Fields>['Type'], Readonly<Record<string, string>>, never, never>

/**
 * The panel's parameters, decoded once by `schema`: what an island reads instead of the host's text. A parameter the
 * panel was not drawn with fails as `IslandParamsInvalid`, whose hint names it, so the island renders one refusal line
 * instead of querying an empty id; the `IslandParams` service keeps its text shape for a plugin's own `ui/*` readers.
 */
export const islandParams = <Fields extends Schema.Struct.Fields>(
  schema: ParamsSchema<Fields>,
): Effect.Effect<Schema.Struct<Fields>['Type'], IslandParamsInvalid, IslandParams> =>
  Effect.gen(function* () {
    const params = yield* IslandParams
    const decoded = Schema.decodeUnknownOption(schema)(params)
    if (Option.isSome(decoded)) return decoded.value
    const param = unreadParam(schema, params)
    return yield* new IslandParamsInvalid({
      param,
      message: `The panel is missing its ${param} panel parameter.`,
      hint: `Open this panel from the view that names its ${param}: a panel opened on its own has no ${param} to read.`,
    })
  })

export const IslandEvents = UiSchema.TaggedEnum({
  OpenPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.Json) },
})
export type IslandEvents = typeof IslandEvents.Type

/** The default export at a plugin's `./ui/*` package subpath. The host loads it only when drawn. */
export interface IslandModule<Events = IslandEvents, R = KernelClient | IslandParams> {
  readonly component: Component.Mountable<{}, Events, R, never>
  readonly events: Schema.Codec<Events>
  /**
   * The URL parameters this plugin's UI owns, declared with `PluginUrl.declare`: the host namespaces them
   * (`p.<plugin>.<name>`), decodes them from the address bar and hands the values to the island through
   * `IslandParams`, so a link to a plugin's view is shareable and a reload restores it.
   */
  readonly urlParams?: Schema.Struct<Schema.Struct.Fields>
}

export { PluginUrl } from './params.ts'
