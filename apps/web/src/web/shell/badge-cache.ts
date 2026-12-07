import { Command, Component } from '@effect/ui'
import type { BadgeCount } from '@maocode/docklayout/ui/view'
import { Effect, Option, Schema } from 'effect'

/**
 * The rail's count pills as this device last saw them (owner r70 #3: Notifications and Update came 1–2 s after the page
 * drew, while the kinds registered and their queries answered). The first paint draws the last counts in place, and
 * each live answer replaces its own; a kind that answers 0 drops its pill as before.
 */

const badgeCacheKey = 'maocode.panel-badges'

export const BadgeCounts = Schema.Record(Schema.String, Schema.Struct({ count: Schema.Int, tone: Schema.Literals(['accent', 'danger']) }))

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(BadgeCounts))

/** The stored counts by kind id: none when nothing is stored, the storage is unreadable or holds another shape. */
export const readBadges = (): Readonly<Record<string, BadgeCount>> => {
  try {
    return Option.getOrElse(decode(globalThis.localStorage.getItem(badgeCacheKey) ?? ''), () => ({}))
  } catch {
    return {}
  }
}

export const RememberBadges = Command.make('RememberBadges', { args: { badges: BadgeCounts } }, ({ badges }) =>
  Effect.sync(() => {
    try {
      globalThis.localStorage.setItem(badgeCacheKey, JSON.stringify(badges))
    } catch {
      // No storage: the next load draws its pills when their queries answer.
    }
  }).pipe(Effect.as(Component.noop)),
)
