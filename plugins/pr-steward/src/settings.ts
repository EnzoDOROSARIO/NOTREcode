import { Schema } from 'effect'

/** What `plugins.builtin.pr-steward.config` holds: the defaults a steward that names none falls back to. */
export const PrStewardSettings = Schema.Struct({
  /** The gh executable when a steward names none. Default `gh`. */
  gh: Schema.optionalKey(Schema.String).annotate({ description: 'The gh executable when a steward names none. Default `gh`.' }),
  /** How often a steward's github.pr trigger polls when it names no interval. Default `2m`. */
  every: Schema.optionalKey(Schema.String).annotate({ description: "How often a steward's github.pr trigger polls when it names no interval. Default `2m`." }),
})
export type PrStewardSettings = typeof PrStewardSettings.Type
