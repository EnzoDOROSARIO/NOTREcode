import { PanelBadge } from '@notrecode/runtime-contracts/ui'
import { Option, Schema } from 'effect'

/**
 * The phone's bottom bar (`web.phoneBar`): which places it holds and how they mark the current place and their counts.
 * The page reads the setting live and resolves it into what it draws without knowing a plugin's kind beyond its id.
 */

/** One place of the bar: `new`, `search`, `more`, `inbox` (the notifications), or any panel kind id. */
const PhonePlace = Schema.String.check(Schema.isMinLength(1))

export const PhoneBar = Schema.Struct({
  places: Schema.Array(PhonePlace).check(Schema.isMinLength(2), Schema.isMaxLength(5)),
  /** Place → the kind whose declared badge the place shows, or a badge this bar declares itself. */
  badges: Schema.optionalKey(Schema.Record(PhonePlace, Schema.Union([Schema.String, PanelBadge]))),
  /** Place → extra panel kinds that keep the place marked current (a thread keeps Threads current). */
  current: Schema.optionalKey(Schema.Record(PhonePlace, Schema.Array(Schema.String))),
  /** What hides the bar: under the keyboard (the default), or on scrolling down too. */
  hides: Schema.optionalKey(Schema.Literals(['keyboard', 'scroll'])),
})
export type PhoneBar = typeof PhoneBar.Type

/** `web.phoneBar` decoded; absent or invalid is `None` (today's bar). */
export const decodePhoneBar = (value: unknown): Option.Option<PhoneBar> => Schema.decodeUnknownOption(PhoneBar)(value)

type PhonePlaceType = 'new' | 'search' | 'more' | 'inbox' | 'panel'

/** One place as the bar draws it: its setting word, what it opens, its DOM id, badge and current kinds. */
export interface PhonePlaceView {
  /** The setting's word for it, deduped after aliasing (`inbox` stays `inbox`); `badges` and `current` key on it. */
  readonly place: string
  readonly type: PhonePlaceType
  /** The panel kind opened and titled: `notification-inbox` for the inbox alias; absent for the other built-ins. */
  readonly panel: string | undefined
  /** The item id today's bar gave this place. */
  readonly id: string
  /** The badge key it reads: `badges[place]` (a kind id, or `phone:<place>` for one the bar declares), else a panel place's own kind. */
  readonly badge: string | undefined
  /** Extra kinds (`current[place]`) that mark the place current beside its own kind. */
  readonly current: ReadonlyArray<string>
  /** New draws as the corner FAB (the unset bar) rather than as a bar item. */
  readonly fab: boolean
}

const inboxKind = 'notification-inbox'
const defaultPlaces = ['threads', 'inbox', 'new', 'search', 'more'] as const

/** The count key of a badge the bar declares itself: kept apart from every panel kind id. */
const phoneBadgeKey = (place: string) => `phone:${place}`

const viewOf = (
  word: string,
  options: { readonly known: (kind: string) => boolean; readonly guest: boolean; readonly bar: PhoneBar | undefined; readonly fab: boolean },
): PhonePlaceView | undefined => {
  const configured = options.bar?.badges?.[word]
  const extra = {
    place: word,
    badge: configured === undefined ? undefined : typeof configured === 'string' ? configured : phoneBadgeKey(word),
    current: options.bar?.current?.[word] ?? [],
  }
  if (word === 'new') return options.guest ? undefined : { ...extra, type: 'new', panel: undefined, id: 'phone-nav-new', fab: options.fab }
  if (word === 'search') return { ...extra, type: 'search', panel: undefined, id: 'phone-nav-search', fab: false }
  if (word === 'more') return { ...extra, type: 'more', panel: undefined, id: 'open-sidebar', fab: false }
  if (word === 'inbox') {
    if (options.guest || !options.known(inboxKind)) return undefined
    return { ...extra, badge: extra.badge ?? inboxKind, type: 'inbox', panel: inboxKind, id: 'phone-nav-inbox', fab: false }
  }
  if (!options.known(word)) return undefined
  return { ...extra, badge: extra.badge ?? word, type: 'panel', panel: word, id: `phone-nav-${word}`, fab: false }
}

const dedupeKey = (view: PhonePlaceView): string =>
  view.type === 'new' || view.type === 'search' || view.type === 'more' ? `builtin:${view.place}` : `panel:${view.panel ?? ''}`

const resolveDefault = (options: { readonly known: (kind: string) => boolean; readonly guest: boolean }): ReadonlyArray<PhonePlaceView> => {
  const resolved: Array<PhonePlaceView> = []
  for (const word of defaultPlaces) {
    const view = viewOf(word, { ...options, bar: undefined, fab: word === 'new' })
    if (view !== undefined) resolved.push(view)
  }
  return resolved
}

/**
 * The bar's places as the view draws them: a configured bar's places in order (unknown kinds left out, `inbox` as the
 * notifications kind, `new` and `inbox` left out for a guest, duplicates after aliasing keeping the first), or today's
 * bar when the setting is unset or fewer than two places survive.
 */
export const resolvePhonePlaces = (
  bar: PhoneBar | undefined,
  options: { readonly known: (kind: string) => boolean; readonly guest: boolean },
): ReadonlyArray<PhonePlaceView> => {
  if (bar === undefined) return resolveDefault(options)
  const resolved: Array<PhonePlaceView> = []
  const seen = new Set<string>()
  for (const word of bar.places) {
    const view = viewOf(word, { ...options, bar, fab: false })
    if (view === undefined) continue
    const key = dedupeKey(view)
    if (seen.has(key)) continue
    seen.add(key)
    resolved.push(view)
  }
  return resolved.length < 2 ? resolveDefault(options) : resolved
}

/** The bar's own declared badges, keyed `phone:<place>`, for the resolved places that show one. */
const phoneBadgeSources = (
  bar: PhoneBar | undefined,
  places: ReadonlyArray<PhonePlaceView>,
): ReadonlyArray<{ readonly kind: string; readonly badge: PanelBadge }> => {
  if (bar === undefined) return []

  return places.flatMap(place => {
    const configured = bar.badges?.[place.place]
    return typeof configured !== 'string' && configured !== undefined && place.badge === phoneBadgeKey(place.place)
      ? [{ kind: place.badge, badge: configured }]
      : []
  })
}

export class PhonePlaces {
  static readonly badgeSources = phoneBadgeSources
}
