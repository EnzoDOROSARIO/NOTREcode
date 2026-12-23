import { Schema } from 'effect'

/**
 * Several accounts for one route (Portkey's load-balanced targets inside an ordered fallback, LiteLLM's deployments under
 * one model): `ids` in their listed order or best first (`models.payers`' ranking: quota left, signed in), then stop or
 * go on with every other usable account best first.
 */
export const AccountSet = Schema.Struct({
  ids: Schema.NonEmptyArray(Schema.String.check(Schema.isNonEmpty())).check(Schema.makeFilter(ids => new Set(ids).size === ids.length || 'repeated id')),
  /** `listed` (default): in this order. `best`: whichever is best placed right now first. */
  order: Schema.optionalKey(Schema.Literals(['listed', 'best'])),
  /** `stop` (default): only these. `any`: then every other usable account, best first. */
  rest: Schema.optionalKey(Schema.Literals(['stop', 'any'])),
})
export type AccountSet = typeof AccountSet.Type

/** Who pays for a route: omitted is any usable account, best first; an id is that account only; a set names several. */
export const AccountChoice = Schema.Union([Schema.String.check(Schema.isNonEmpty()), AccountSet])
export type AccountChoice = typeof AccountChoice.Type
