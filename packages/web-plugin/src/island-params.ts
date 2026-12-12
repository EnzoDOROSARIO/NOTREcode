import { Effect, Option, Schema } from 'effect'
import { IslandParams } from './island.ts'

/**
 * A panel opened without a parameter its island reads: the host handed it `{}` (a link, a restored layout, an OpenPanel
 * event naming no thread), so the island has nothing to read and says so instead of querying an empty id.
 */
export class IslandParamsInvalid extends Schema.TaggedError<IslandParamsInvalid>()('notrecode/web/IslandParamsInvalid', {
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
 *
 * It lives apart from `island.ts` so a shell that only provides `IslandParams` at boot carries neither this decode nor
 * the refusal's two sentences: the panels that read parameters load this module with their own island chunk.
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
