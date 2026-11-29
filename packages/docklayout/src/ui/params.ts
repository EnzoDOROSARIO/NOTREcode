import { Schema } from 'effect'

/** A panel's params: what its kind's instance key and its body read, stored with the layout. */
export const Params = Schema.Record(Schema.String, Schema.Json)
export type Params = typeof Params.Type

/** The key a slot item's body is loaded under, distinct from any kind id. */
export const slotItemKey = (item: { readonly slot: string; readonly id: string }) => `slot:${item.slot}/${item.id}`
