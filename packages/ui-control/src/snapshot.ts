import { Schema } from 'effect'

/**
 * What a controller shows, as data, so every driver reads one description: WebMCP, the TUI MCP, replay, Playwright and a
 * scene viewer ask for a snapshot instead of reaching into a DOM or a terminal buffer. It holds no free text a user typed
 * -- a composer's length, never its contents -- and no surface-specific object, so any surface, in any process, produces
 * a record another one can compare against its own.
 */

/** A name the surface uses for one thing in it: an overlay id, a list id, an item id, an island id. */
export const UiIdentifier = Schema.String.check(Schema.isMinLength(1))
export type UiIdentifier = typeof UiIdentifier.Type

/** Monotonic per controller: a command that changes state raises it, a refusal leaves it alone. */
export const UiRevision = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))
export type UiRevision = typeof UiRevision.Type

/** Where the user is: a web route with the URL it shows, or one TUI screen. */
export const UiPlace = Schema.Union([
  Schema.Struct({ _tag: Schema.tag('web'), url: Schema.String, route: Schema.String }),
  Schema.Struct({ _tag: Schema.tag('tui'), screen: Schema.String }),
])
export type UiPlace = typeof UiPlace.Type

/** One panel open over the place: a palette, a dialog, a drawer. */
export const UiOverlay = Schema.Struct({ id: UiIdentifier, kind: Schema.String })
export type UiOverlay = typeof UiOverlay.Type

/** One row a driver can address by id: a thread, a command, a message. `list` names the list it sits in. */
export const UiListItem = Schema.Struct({
  id: UiIdentifier,
  list: UiIdentifier,
  selected: Schema.optionalKey(Schema.Boolean),
})
export type UiListItem = typeof UiListItem.Type

export const UiSnapshot = Schema.Struct({
  revision: UiRevision,
  surface: Schema.Literals(['web', 'tui']),
  place: UiPlace,
  overlays: Schema.Array(UiOverlay),
  /** The id of what holds the keyboard: an item, an overlay, an island; null when nothing does. */
  focus: Schema.NullOr(UiIdentifier),
  /** The rows a driver may click by id, in the order the surface shows them. */
  items: Schema.Array(UiListItem),
  /** How many characters the composer holds. Its text stays in its surface: no replay file and no remote driver needs it. */
  composerLength: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Each Effect UI island's state, keyed by island id. */
  islands: Schema.Record(Schema.String, Schema.Json),
})
export type UiSnapshot = typeof UiSnapshot.Type

/**
 * Decode what a surface reported, refusing every key the contract does not name: a snapshot that carries a composer's
 * text, a token or a draft fails here instead of travelling into a replay file or a remote driver.
 */
export const decodeUiSnapshot = (input: unknown) => Schema.decodeUnknownEffect(UiSnapshot, { onExcessProperty: 'error' })(input)

/**
 * The invariants a Schema cannot state, each with the edit that resolves it: ids used twice, a place whose `_tag` and
 * `surface` disagree, a blank island id. A controller checks its next frame against these before publishing it, and the
 * conformance kit checks every snapshot it reads.
 */
export const uiSnapshotFindings = (snapshot: UiSnapshot): ReadonlyArray<string> => {
  const findings: Array<string> = []
  if (snapshot.place._tag !== snapshot.surface)
    findings.push(`place is \`${snapshot.place._tag}\` while surface is \`${snapshot.surface}\`: a snapshot names one surface`)
  const overlayIds = new Set<string>()
  for (const overlay of snapshot.overlays) {
    if (overlayIds.has(overlay.id)) findings.push(`overlay id \`${overlay.id}\` is open twice: an overlay id is unique in one frame`)
    overlayIds.add(overlay.id)
  }
  const itemKeys = new Set<string>()
  for (const item of snapshot.items) {
    const key = `${item.list}\u0000${item.id}`
    if (itemKeys.has(key)) findings.push(`item \`${item.id}\` appears twice in list \`${item.list}\`: a row is addressable by id`)
    itemKeys.add(key)
  }
  for (const island of Object.keys(snapshot.islands))
    if (island.trim() === '') findings.push('an island is keyed by an empty id: key it by the island id the web app mounts')
  if (snapshot.focus !== null && snapshot.focus.trim() === '') findings.push('focus names an empty id: use null when nothing holds the keyboard')
  return findings
}
