import { type Component, UiSchema } from '@effect/ui'
import { Context, Schema } from 'effect'
import type { KernelClient } from './client.ts'

/** The parameters the host supplies to this instance, as text. */
export class IslandParams extends Context.Service<IslandParams, Readonly<Record<string, string>>>()('maocode/web/IslandParams') {}

export const IslandEvents = UiSchema.TaggedEnum({
  OpenPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.Json) },
})
export type IslandEvents = typeof IslandEvents.Type

/** The default export at a plugin's `./ui/*` package subpath. The host loads it only when drawn. */
export interface IslandModule<Events = IslandEvents, R = KernelClient | IslandParams> {
  readonly component: Component.Mountable<{}, Events, R, never>
  readonly events: Schema.Codec<Events>
}
