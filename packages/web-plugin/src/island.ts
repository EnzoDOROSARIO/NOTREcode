import { type Component, UiSchema } from '@effect/ui'
import { Context, Schema } from 'effect'
import type { KernelClient } from './client.ts'

/** The parameters the host supplies to this instance, as text. */
export class IslandParams extends Context.Service<IslandParams, Readonly<Record<string, string>>>()('maocode/web/IslandParams') {}

/**
 * What an island asks of the page that hosts it: open a panel (`OpenPanel`), or name its own tab (`TitleChanged`: the
 * panel's title, kept with the layout and shown on its tab and its rail entry; `''` gives the kind's title back).
 */
export const IslandEvents = UiSchema.TaggedEnum({
  OpenPanel: {
    kind: Schema.String,
    params: Schema.Record(Schema.String, Schema.Json),
    /** Open it in a split beside the panel the island is drawn in (DSH's "Open beside"); a phone shows it in place. */
    beside: Schema.optionalKey(Schema.Boolean),
    /** Open it in place of the panel the island is drawn in, which closes (a launcher's pick). */
    replace: Schema.optionalKey(Schema.Boolean),
  },
  TitleChanged: { title: Schema.String },
  /**
   * An item of the composer's attachment row (`thread.composer.attachments`) now holds `count` things the next message
   * carries without words (the annotations' drafts): while any item holds one, Send works on an empty draft.
   */
  SendableChanged: { count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) },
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
