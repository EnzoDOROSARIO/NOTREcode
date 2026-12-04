import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Menu, MenuTrigger, Popover, Tooltip } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { Clock, Effect, Schema, Stream } from 'effect'
import {
  AccountKind,
  accountsDisable,
  accountsEnable,
  accountsList,
  accountsThread,
  accountsUseForThread,
  accountsWorking,
  ExtraUsage,
  QuotaWindow,
} from '../contracts.ts'
import { QuotaSummary } from '../quota-summary.ts'
import { panelGlyphs } from './panel-styles.ts'

/**
 * DSH's account chips in the status bar (`statusbar.items`), ported from `@dshfiles/ai-accounts`' `QuotaStatusLine`: one
 * segment per account in the person's order — the provider's mark, the short name, a thin meter of what is left of the
 * window that limits it, the percent and that window's reset. An account that is off stays in its place, dimmed, and
 * reads "off". Hovering a segment shows its card of every window with its reset day and time, and whether the focused
 * thread uses it; a press opens the account cards (every account) with each window's bar, the limit-reached state,
 * when it was read, extra usage and the Enable switch; a right click opens the chip menu. It reads the last recorded
 * quota (`accounts.list`), which spends nothing, at mount, every minute and when the cards open. The slot hands it the
 * focused thread (`IslandParams.threadId`).
 */

const Chip = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: AccountKind,
  /** API-key accounts: the provider the key pays for, which names the mark. */
  provider: Schema.NullOr(Schema.String),
  windows: Schema.Array(QuotaWindow),
  extra: Schema.NullOr(ExtraUsage),
  /** How many threads it works for right now (`accounts.working`). */
  working: Schema.Number,
  enabled: Schema.Boolean,
  /** Routing skips it until a reset: a plan window is spent. */
  exhausted: Schema.Boolean,
  /** The last status check found it signed out. */
  signedOut: Schema.Boolean,
  /** Why the quota reads nothing, with the next step, when it does. */
  reason: Schema.NullOr(Schema.String),
  /** When the quota was last read; `null` before the first reading. */
  checkedAt: Schema.NullOr(Schema.Number),
  /** The focused thread's turns were last routed to it (`accounts.thread`). */
  inUse: Schema.Boolean,
  /** A person chose it for the focused thread (`accounts.useForThread`). */
  chosen: Schema.Boolean,
})

/**
 * The status bar's chip preferences (`web.statusChips`), read and written by id: this plugin cannot depend on the
 * config plugin's contracts (config reaches the runtime, which loads this plugin).
 */
const Prefs = Schema.Struct({
  order: Schema.Array(Schema.String),
  pinned: Schema.Array(Schema.String),
  hidden: Schema.Array(Schema.String),
  shortNames: Schema.Boolean,
})
type Prefs = typeof Prefs.Type
const prefsKey = 'web.statusChips'
const defaultPrefs: Prefs = { order: [], pinned: [], hidden: [], shortNames: true }
const Configured = Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.Json })) })
type Chip = typeof Chip.Type

const Message = UiSchema.TaggedEnum({
  Loaded: { chips: Schema.Array(Chip), now: Schema.Number, thread: Schema.String, prefs: Prefs },
  Failed: {},
  Refreshed: {},
  /** A press on a chip: the cards open against the bar, or close when they are open for that chip. */
  Clicked: { account: Schema.String },
  /** The cards asked to close: Escape, a press outside, focus leaving. */
  ClosedCards: {},
  /** The pointer rested on a chip (or focus reached it): its hover card shows. */
  Hovered: { account: Schema.String },
  Unhovered: { account: Schema.String },
  /** A card's Enable switch: the owner turns an account on or off for routing. */
  ToggledEnabled: { account: Schema.String, enabled: Schema.Boolean },
  /** A right click (or the Menu key) on a chip opens the chip menu for that account. */
  OpenedChipMenu: { account: Schema.String },
  ToggledChipMenu: { open: Schema.Boolean },
  /** An entry of the chip menu (DSH's): use for this thread, pin, move, hide, show hidden, short names. */
  PickedChipAction: { value: Schema.String },
  /** The chip menu finished closing: a preference picked in it applies now, once the chip it hung from may leave. */
  SettledChipMenu: { open: Schema.Boolean },
  /** The cards' +: the add-account dialog opens over the page and the cards close. */
  PressedAddAccount: {},
  ClosedAddAccount: { added: Schema.String },
})

class LoadAccounts extends Command.Service<LoadAccounts>()('ai-accounts-status/LoadAccounts', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const thread = (yield* IslandParams).threadId ?? ''
      return () =>
        Effect.all([
          client.invoke(accountsList, {}),
          // The count and the thread's account are niceties: a server that cannot say leaves them out, not the quota.
          client.invoke(accountsWorking, {}).pipe(Effect.orElseSucceed(() => [])),
          thread === '' ? Effect.succeed({ accounts: [] }) : client.invoke(accountsThread, { thread }).pipe(Effect.orElseSucceed(() => ({ accounts: [] }))),
          client.invokeById('config.get', { key: prefsKey }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Configured)),
            Effect.flatMap(found => Schema.decodeUnknownEffect(Prefs)(found.settings[0]?.value)),
            Effect.orElseSucceed(() => defaultPrefs),
          ),
          Clock.currentTimeMillis,
        ]).pipe(
          Effect.map(([views, working, routed, prefs, now]) =>
            Message.Loaded({
              now,
              thread,
              prefs,
              chips: views.map(view => ({
                id: view.account.id,
                name: view.account.displayName,
                kind: view.account.kind,
                provider: view.account.provider,
                windows: view.quota?.windows ?? [],
                extra: view.quota?.extraUsage ?? null,
                working: working.find(entry => entry.account === view.account.id)?.threads.length ?? 0,
                enabled: view.account.enabled,
                exhausted: view.quota?.exhausted === true,
                signedOut: view.auth?.state === 'unauthenticated',
                reason: view.quota?.reason ?? null,
                checkedAt: view.quota?.checkedAt ?? null,
                inUse: routed.accounts.some(entry => entry.account === view.account.id),
                chosen: routed.accounts.some(entry => entry.account === view.account.id && entry.pinned),
              })),
            }),
          ),
          // A status bar reports no errors: a read this page may not make is chips that are not there.
          Effect.orElseSucceed(() => Message.Failed()),
        )
    }),
  )
}

/** The card's Enable switch: `accounts.enable` or `accounts.disable`, then the cards read again. */
class SetEnabled extends Command.Service<SetEnabled>()('ai-accounts-status/SetEnabled', {
  args: { account: Schema.String, enabled: Schema.Boolean },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ account, enabled }) =>
        client.invoke(enabled ? accountsEnable : accountsDisable, { account }).pipe(
          Effect.as(Message.Refreshed()),
          // A page that may not change accounts keeps the switch where it was: the read that follows shows the truth.
          Effect.orElseSucceed(() => Message.Refreshed()),
        )
    }),
  )
}

/** Writes the chip preferences (`config.set`, the owner's page), then the chips read them back. */
class SavePrefs extends Command.Service<SavePrefs>()('ai-accounts-status/SavePrefs', { args: { prefs: Prefs }, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ prefs }) =>
        client
          .invokeById('config.set', {
            key: prefsKey,
            value: { order: [...prefs.order], pinned: [...prefs.pinned], hidden: [...prefs.hidden], shortNames: prefs.shortNames },
          })
          .pipe(
            Effect.as(Message.Refreshed()),
            Effect.orElseSucceed(() => Message.Refreshed()),
          )
    }),
  )
}

/** \"Use this account for this thread\" and its way back (`accounts.useForThread`). */
class UseForThread extends Command.Service<UseForThread>()('ai-accounts-status/UseForThread', {
  args: { thread: Schema.String, account: Schema.String, release: Schema.Boolean },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, account, release }) =>
        client.invoke(accountsUseForThread, release ? { thread, account, release } : { thread, account }).pipe(
          Effect.as(Message.Refreshed()),
          Effect.orElseSucceed(() => Message.Refreshed()),
        )
    }),
  )
}

/** A chip's element id: what the chip menu and the cards are placed against. */
const chipId = (account: string) => `account-chip-${account}`
/** The row of chips: the cards open against it, as DSH's popover opens against its strip. */
const rowId = 'account-status-row'

/** The chips in the order the person set: pinned first, then their order, then the rest as the accounts list them. */
const orderedChips = (chips: ReadonlyArray<Chip>, prefs: Prefs) => {
  const rank = (chip: Chip) => {
    const at = prefs.order.indexOf(chip.id)
    return at === -1 ? prefs.order.length + chips.indexOf(chip) : at
  }
  return chips.toSorted((a, b) => Number(prefs.pinned.includes(b.id)) - Number(prefs.pinned.includes(a.id)) || rank(a) - rank(b))
}

/** The preferences once the chip menu's `value` ran on `account` (`shown`: the chips drawn, in order). */
const nextPrefs = (prefs: Prefs, value: string, account: string, shown: ReadonlyArray<string>): Prefs => {
  if (value === 'pin') return { ...prefs, pinned: [...prefs.pinned, account] }
  if (value === 'unpin') return { ...prefs, pinned: prefs.pinned.filter(id => id !== account) }
  if (value === 'hide') return { ...prefs, hidden: [...prefs.hidden, account] }
  if (value === 'show-hidden') return { ...prefs, hidden: [] }
  if (value === 'short-names') return { ...prefs, shortNames: !prefs.shortNames }
  const at = shown.indexOf(account)
  const to = value === 'left' ? at - 1 : value === 'right' ? at + 1 : -1
  if (at === -1 || to < 0 || to >= shown.length) return prefs
  const order = [...shown]
  order[at] = shown[to] ?? account
  order[to] = account
  return { ...prefs, order }
}

const money = (value: number, currency: string | null) =>
  currency === null ? value.toFixed(2) : new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value)

/** DSH's extra usage line: "0,00 € of 200,00 €", the percent of the cap when the provider gives no amounts, or "On". */
const extraAmount = (extra: ExtraUsage) => {
  if (extra.used !== null && extra.monthlyLimit !== null) return `${money(extra.used, extra.currency)} of ${money(extra.monthlyLimit, extra.currency)}`
  return extra.usedPercent === null ? 'On' : `${Math.round(extra.usedPercent)}% of the cap used`
}

/** How much of the cap extra usage spent, for its bar; null when the provider says neither. */
const extraUsed = (extra: ExtraUsage) => {
  if (extra.usedPercent !== null) return extra.usedPercent
  if (extra.used === null || extra.monthlyLimit === null || extra.monthlyLimit <= 0) return null
  return Math.min(100, (extra.used / extra.monthlyLimit) * 100)
}

/** `CA` for "Claude Alex", `MV1` for "Mistral Vibe 1": the chip's short name, as DSH draws it. */
const initials = (name: string) =>
  name
    .split(/[\s._-]+/u)
    .filter(word => word !== '')
    .slice(0, 3)
    .map(word => word[0]?.toUpperCase() ?? '')
    .join('')

/** \"just now\", \"5m ago\", \"3h ago\": how old a reading is. */
const ago = (at: number, now: number) => {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`
}

/** "Working for 2 threads": what the chip's count stands for, said in full. */
const workingWords = (count: number) => `Working for ${count} ${count === 1 ? 'thread' : 'threads'}`

/** Why an account shows no numbers: signed out, or the reason its quota read left. */
const unreadWords = (chip: Chip) => {
  if (chip.signedOut) return 'Sign in again: run `mao accounts login` for this account.'
  return chip.reason ?? 'No quota reading yet: it appears once the account reports its usage.'
}

// The provider marks, as DSH's `ProviderGlyph` draws them: a mask painted in the maker's colour; GitHub's, OpenCode's and the
// plain key take the text colour, as DSH draws its neutral brands.
const glyph = {
  display: 'inline-flex',
  flex: 'none',
  width: '12px',
  height: '12px',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const
const marks = {
  claude: css.class(glyph, {
    backgroundColor: 'maker-anthropic',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cg stroke='black' stroke-linecap='round' stroke-width='2.4'%3E%3Cpath d='M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4'/%3E%3C/g%3E%3C/svg%3E")`,
  }),
  codex: css.class(glyph, {
    backgroundColor: 'maker-openai',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.8956zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z' fill='black' fill-rule='evenodd'/%3E%3C/svg%3E")`,
  }),
  opencode: css.class(glyph, {
    backgroundColor: 'currentColor',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='-72 -42 384 384'%3E%3Cpath d='M180 240H60V120H180V240Z' fill='black' fill-opacity='.45'/%3E%3Cpath d='M180 60H60V240H180V60ZM240 300H0V0H240V300Z' fill='black'/%3E%3C/svg%3E")`,
  }),
  mistral: css.class(glyph, {
    backgroundColor: 'maker-mistral',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 5 5'%3E%3Cpath d='M0 0h1v5H0zM4 0h1v5H4zM1 1h1v1H1zM3 1h1v1H3zM2 2h1v1H2zM1 2h1v1H1zM3 2h1v1H3z' fill='black'/%3E%3C/svg%3E")`,
  }),
  vibe: css.class(glyph, {
    backgroundColor: 'maker-mistral',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M3 5h18v14H3z' fill='none' stroke='black' stroke-width='1.8'/%3E%3Cpath d='m7 10 2.5 2L7 14M12.5 14H17' fill='none' stroke='black' stroke-linecap='round' stroke-width='1.8'/%3E%3C/svg%3E")`,
  }),
  copilot: css.class(glyph, {
    backgroundColor: 'currentColor',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.4.7-4.1-1.4-4.1-1.4-.6-1.4-1.4-1.8-1.4-1.8-1.1-.8.1-.8.1-.8 1.2.1 1.9 1.3 1.9 1.3 1.1 1.9 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.6-1.4-5.6-6a4.7 4.7 0 0 1 1.2-3.2c-.1-.3-.5-1.6.1-3.2 0 0 1-.3 3.3 1.2a11.4 11.4 0 0 1 6 0C17.1 4.9 18.1 5.2 18.1 5.2c.6 1.6.2 2.9.1 3.2a4.7 4.7 0 0 1 1.2 3.2c0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.4c0 .3.2.7.8.6A12 12 0 0 0 12 .3Z'/%3E%3C/svg%3E")`,
  }),
  key: css.class(glyph, {
    backgroundColor: 'currentColor',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cg fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='7.5' cy='15.5' r='5.5'/%3E%3Cpath d='m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3'/%3E%3C/g%3E%3C/svg%3E")`,
  }),
}
/** An API key's mark is the provider it pays for: Mistral, Anthropic, OpenAI, else a key. */
const apiMarks = { mistral: marks.mistral, anthropic: marks.claude, openai: marks.codex } as const
const markOf = (chip: Chip) =>
  chip.kind === 'api' ? (Object.entries(apiMarks).find(([provider]) => provider === chip.provider)?.[1] ?? marks.key) : marks[chip.kind]
const kindNames = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', copilot: 'GitHub Copilot', vibe: 'Mistral Vibe', api: 'API key' } as const

const toneText = {
  ok: css.class({ color: 'fg-muted' }),
  low: css.class({ color: 'warning-ink', fontWeight: 'medium' }),
  critical: css.class({ color: 'danger-ink', fontWeight: 'medium' }),
}
const toneFill = {
  ok: css.class({ backgroundColor: 'fg-muted' }),
  low: css.class({ backgroundColor: 'warning-ink' }),
  critical: css.class({ backgroundColor: 'danger-ink' }),
}

const floating = css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible' })

const styles = {
  wrap: css.class({ position: 'relative', display: 'inline-flex', minWidth: 0 }),
  row: css.class({ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.25, outline: 'none' }),
  // One chip and its hover card: a flex box, so the chip's line box adds nothing to the bar's 20 px.
  slot: css.class({ display: 'inline-flex' }),
  floating,
  menuPopup: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 'px',
    minWidth: '240px',
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  menuEntry: css.class({
    display: 'flex',
    alignItems: 'center',
    minHeight: '32px',
    paddingInline: 1.25,
    borderRadius: 'md',
    fontSize: 'sm',
    cursor: 'pointer',
    userSelect: 'none',
    outline: 'none',
    '&[data-highlighted]': { backgroundColor: 'bg-hover' },
    '&[data-disabled]': { color: 'fg-subtle', cursor: 'default' },
    phone: { minHeight: '44px' },
  }),
  // DSH's compact segment: 20 px tall, a hover fill only, no box while healthy.
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    height: '20px',
    paddingInline: 0.5,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    lineHeight: 'none',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[data-popup-open]': { backgroundColor: 'bg-hover' },
    // An account that is off keeps its place, dimmed, with its mark in grey.
    '&[data-off]': { color: 'fg-subtle' },
    '&[data-off] > [data-mark]': { backgroundColor: 'fg-subtle' },
    phone: { height: 'auto', minHeight: '44px' },
    touch: { height: 'auto', minHeight: '44px' },
  }),
  name: css.class({
    maxWidth: '48px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    color: 'fg-muted',
    '[data-in-use] > &': { color: 'fg', fontWeight: 'medium' },
  }),
  longName: css.class({ maxWidth: '112px', overflow: 'hidden', textOverflow: 'ellipsis', '[data-in-use] > &': { color: 'fg', fontWeight: 'medium' } }),
  // A 24 × 3 track, the fill what is left.
  meter: css.class({
    position: 'relative',
    flex: 'none',
    width: '24px',
    height: '3px',
    borderRadius: 'full',
    backgroundColor: 'border-strong',
    overflow: 'hidden',
  }),
  fill: css.class({ position: 'absolute', insetBlock: 0, left: 0, borderRadius: 'full' }),
  reset: css.class({ color: 'fg-muted', fontWeight: 'normal' }),
  // The threads it works for now: a small count beside the quota, the words in its label.
  working: css.class({
    minWidth: '14px',
    paddingInline: 0.5,
    borderRadius: 'full',
    backgroundColor: 'accent-subtle',
    color: 'accent-ink',
    textAlign: 'center',
  }),
  // The hover card: DSH's dark tooltip, every window on its own line.
  tip: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    maxWidth: 'min(420px, calc(100vw - 16px))',
    paddingBlock: 0.75,
    paddingInline: 1.25,
    borderRadius: 'md',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    fontSize: 'xs',
    lineHeight: 'snug',
    fontVariantNumeric: 'tabular-nums',
    boxShadow: 'popover',
  }),
  tipName: css.class({ fontWeight: 'semibold' }),
  popover: css.class({
    boxSizing: 'border-box',
    width: 'min(360px, calc(100vw - 16px))',
    maxHeight: 'min(640px, 75vh)',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    padding: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  cardsHead: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, paddingLeft: 1 }),
  cardsTitle: css.class({ fontSize: 'xs', fontWeight: 'semibold', color: 'fg-muted' }),
  addButton: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    padding: 0,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&:focus-visible': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    touch: { width: '44px', height: '44px' },
  }),
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg',
    // A spent account's card is tinted, as DSH's is; one that is off steps back, its switch still at full strength.
    '&[data-limit]': { borderColor: 'danger-ink', backgroundColor: 'danger-subtle' },
    '&[data-disabled] > [data-part="account-card-body"]': { opacity: 0.5 },
  }),
  cardBody: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75 }),
  cardHead: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }),
  cardName: css.class({
    flex: 1,
    minWidth: 0,
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 'sm',
    fontWeight: 'semibold',
    color: 'fg',
  }),
  badge: css.class({
    flex: 'none',
    paddingInline: 0.75,
    paddingBlock: 0.25,
    borderRadius: 'md',
    backgroundColor: 'danger-ink',
    color: 'bg',
    fontSize: '2xs',
    fontWeight: 'medium',
  }),
  off: css.class({ flex: 'none', fontSize: '3xs', fontWeight: 'medium', letterSpacing: 'open', color: 'fg-muted' }),
  window: css.class({
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    alignItems: 'baseline',
    columnGap: 1,
    rowGap: 0.5,
    fontSize: 'xs',
    color: 'fg-muted',
    fontVariantNumeric: 'tabular-nums',
  }),
  windowLeft: css.class({ color: 'fg', fontWeight: 'semibold' }),
  spentText: css.class({ color: 'danger-ink', fontWeight: 'medium' }),
  wideBar: css.class({ gridColumn: '1 / -1', position: 'relative', height: '4px', borderRadius: 'full', backgroundColor: 'bg-active', overflow: 'hidden' }),
  wideFill: css.class({
    position: 'absolute',
    insetBlock: 0,
    left: 0,
    borderRadius: 'full',
    backgroundColor: 'fg-muted',
    '&[data-full]': { backgroundColor: 'danger-ink' },
  }),
  span: css.class({ gridColumn: '1 / -1' }),
  note: css.class({ margin: 0, fontSize: 'xs', color: 'fg-muted' }),
  unread: css.class({ margin: 0, fontSize: 'xs', color: 'fg', fontWeight: 'semibold' }),
  // The card's Enable switch: the settings' switch (a 32 × 18 track) below a rule, a 32 px (44 on a phone) target.
  switchRow: css.class({ display: 'flex', paddingTop: 0.5, borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' }),
  switchTarget: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    phone: { minHeight: '44px', minWidth: '44px' },
    touch: { minHeight: '44px', minWidth: '44px' },
  }),
  track: css.class({
    position: 'relative',
    flex: 'none',
    width: '32px',
    height: '18px',
    borderRadius: 'full',
    backgroundColor: 'border-strong',
    transitionProperty: 'background-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
    '&::after': {
      content: '""',
      position: 'absolute',
      top: '2px',
      left: '2px',
      width: '14px',
      height: '14px',
      borderRadius: 'round',
      backgroundColor: 'bg-raised',
      boxShadow: 'control',
      transitionProperty: 'transform',
      transitionDuration: 'fast',
      transitionTimingFunction: 'out',
    },
    '[aria-checked="true"] > &': { backgroundColor: 'control-on', '&::after': { transform: 'translateX(14px)' } },
  }),
}

const Model = Schema.Struct({
  chips: Schema.Array(Chip),
  now: Schema.Number,
  /** The account cards are open, against the chip in `cardsFor`. */
  open: Schema.Boolean,
  cardsFor: Schema.String,
  /** The chip whose hover card shows, `''` for none. */
  tip: Schema.String,
  thread: Schema.String,
  prefs: Prefs,
  /** The chip the menu is for, `''` when it is closed. */
  menuFor: Schema.String,
  menuOpen: Schema.Boolean,
  /** Preferences picked in the menu, applied when it has closed (Hide takes away the chip the menu is anchored to). */
  pending: Schema.NullOr(Prefs),
  /** The add-account dialog is open. */
  adding: Schema.Boolean,
})

/** The add-account dialog the AI accounts panel opens too, loaded with the first press of +. */
export const AddAccountChild = Component.lazy('AddAccountDialog', () => import('./add-account.ts').then(module => module.AddAccountDialog))

const StatusDef = Html.component({ name: 'AccountStatus', model: Model, message: Message, events: IslandEvents })

export const AccountStatusNoDeps = StatusDef.make({
  init: $ =>
    $.set({
      chips: [],
      now: 0,
      open: false,
      cardsFor: '',
      tip: '',
      thread: '',
      prefs: defaultPrefs,
      menuFor: '',
      menuOpen: false,
      pending: null,
      adding: false,
    }).run(LoadAccounts.make()),
  update: {
    Loaded: ($, { chips, now, thread, prefs }) => $.evolve({ chips, now, thread, prefs }),
    OpenedChipMenu: ($, { account }) => $.evolve({ menuFor: account, menuOpen: true, open: false, tip: '' }),
    ToggledChipMenu: ($, { open }) => $.evolve({ menuOpen: open && $.model.menuFor !== '' }),
    PickedChipAction: ($, { value }) => {
      const account = $.model.menuFor
      const closed = $.evolve({ menuOpen: false })
      if (account === '') return closed
      if (value === 'use' || value === 'release')
        return $.model.thread === '' ? closed : closed.run(UseForThread.make({ thread: $.model.thread, account, release: value === 'release' }))
      const shown = orderedChips($.model.chips, $.model.prefs)
        .filter(chip => !$.model.prefs.hidden.includes(chip.id))
        .map(chip => chip.id)
      const prefs = nextPrefs($.model.prefs, value, account, shown)
      return $.evolve({ menuOpen: false, pending: prefs })
    },
    // Drawn as the menu settles closed, then written: the read after the write answers with the same preferences.
    SettledChipMenu: ($, { open }) =>
      open || $.model.pending === null ? $.evolve({}) : $.evolve({ prefs: $.model.pending, pending: null }).run(SavePrefs.make({ prefs: $.model.pending })),
    Failed: $ => $.evolve({ chips: [], open: false }),
    Refreshed: $ => $.run(LoadAccounts.make()),
    Clicked: ($, { account }) =>
      $.model.open && $.model.cardsFor === account ? $.evolve({ open: false }) : $.evolve({ open: true, cardsFor: account, tip: '' }).run(LoadAccounts.make()),
    ClosedCards: $ => $.evolve({ open: false }),
    PressedAddAccount: $ => $.evolve({ open: false, adding: true, tip: '' }),
    ClosedAddAccount: ($, { added }) => (added === '' ? $.evolve({ adding: false }) : $.evolve({ adding: false }).run(LoadAccounts.make())),
    Hovered: ($, { account }) => ($.model.open || $.model.menuOpen ? $.evolve({}) : $.evolve({ tip: account })),
    Unhovered: ($, { account }) => ($.model.tip === account ? $.evolve({ tip: '' }) : $.evolve({})),
    ToggledEnabled: ($, { account, enabled }) =>
      $.evolve({ chips: $.model.chips.map(chip => (chip.id === account ? { ...chip, enabled } : chip)) }).run(SetEnabled.make({ account, enabled })),
  },
  // A minute is the countdown's grain: the reading itself changes when a turn records it, so this costs one cheap read.
  subscriptions: () => [Subscription.make('tick', Stream.tick('60 seconds').pipe(Stream.map(() => Message.Refreshed())))],
  view: (h, model) => {
    const ordered = orderedChips(model.chips, model.prefs)
    const shown = ordered.filter(chip => !model.prefs.hidden.includes(chip.id))
    const hiddenCount = ordered.length - shown.length
    if (ordered.length === 0) return h.span([])
    // The bar is what is left, as DSH draws it: a full bar is a fresh window, an empty one a spent window.
    const wideMeter = (left: number, full: boolean) =>
      h.span.class(styles.wideBar).children(
        h.span
          .class(styles.wideFill)
          .attr('data-full', full ? '' : undefined)
          .style({ width: `${left}%` }),
      )
    const mark = (each: Chip) => h.span.class(markOf(each)).attr('data-mark', each.kind).attr('role', 'img').attr('aria-label', kindNames[each.kind])
    const tipLines = (each: Chip) => [
      h.span.class(styles.tipName).children(each.name),
      ...(each.enabled ? [] : [h.span.children('Off · not used for model routing')]),
      ...(each.windows.length === 0
        ? [h.span.children(unreadWords(each))]
        : each.windows.map(window => h.span.key(window.id).attr('data-tip-window', window.id).children(QuotaSummary.windowLine(window, model.now)))),
      ...(each.extra === null || !each.extra.enabled ? [] : [h.span.children(`Extra usage: ${extraAmount(each.extra)}`)]),
      ...(each.inUse ? [h.span.children('In use by this thread')] : []),
      ...(each.working === 0 ? [] : [h.span.children(workingWords(each.working))]),
    ]
    const chip = (each: Chip) => {
      const segment = QuotaSummary.segment({ windows: each.windows, enabled: each.enabled, exhausted: each.exhausted, signedOut: each.signedOut }, model.now)
      return Tooltip(h, {
        key: `tip-${each.id}`,
        props: {
          open: model.tip === each.id && !model.open && !model.menuOpen,
          side: 'top',
          align: 'start',
          sideOffset: 6,
          delay: 300,
          describesTrigger: true,
          collisionPadding: 8,
        },
        onEmit: {
          RequestedOpen: () => Message.Hovered({ account: each.id }),
          RequestedClose: () => Message.Unhovered({ account: each.id }),
        },
        view: tip =>
          h.span
            .key(each.id)
            .class(styles.slot)
            .children(
              // The chip is the chip menu's trigger (ui-kit's `MenuTrigger`): a press opens the cards, and the menu,
              // opened by a right click (the Menu key and Shift+F10 send one too), hangs from the chip it was opened on.
              tip
                .trigger(
                  MenuTrigger(h, {
                    element: h.button
                      .attr('type', 'button')
                      .attr('id', chipId(each.id))
                      .attr('data-account-chip', each.id)
                      .attr('data-in-use', each.inUse ? '' : undefined)
                      .attr('data-off', each.enabled ? undefined : '')
                      .attr('data-tone', segment.tone)
                      .attr('data-pinned', model.prefs.pinned.includes(each.id) ? '' : undefined)
                      .attr('aria-label', each.name)
                      .attr('aria-expanded', model.open && model.cardsFor === each.id ? 'true' : 'false')
                      .class(styles.chip)
                      .on('contextmenu', Message.OpenedChipMenu({ account: each.id }), { preventDefault: true }),
                    props: { open: model.menuOpen && model.menuFor === each.id, popupId: 'account-chip-menu' },
                    onPress: Message.Clicked({ account: each.id }),
                  }),
                )
                .children(
                  mark(each),
                  h.span.class(model.prefs.shortNames ? styles.name : styles.longName).children(model.prefs.shortNames ? initials(each.name) : each.name),
                  h.span
                    .class(styles.meter)
                    .attr('aria-hidden', 'true')
                    .children(
                      ...(segment.window === undefined ? [] : [h.span.class(styles.fill, toneFill[segment.tone]).style({ width: `${segment.fill}%` })]),
                    ),
                  h.span.class(toneText[segment.tone]).attr('data-part', 'account-words').children(segment.words),
                  ...(segment.reset === null ? [] : [h.span.class(styles.reset).attr('data-part', 'account-reset').children(`· ${segment.reset}`)]),
                  ...(each.working === 0
                    ? []
                    : [
                        h.span
                          .class(styles.working)
                          .attr('data-part', 'account-working')
                          .attr('aria-label', workingWords(each.working))
                          .children(`${each.working}`),
                      ]),
                ),
              tip.positioner(h.div.class(styles.floating)).children(
                tip
                  .popup(h.div.class(styles.tip))
                  .attr('data-part', 'account-tip')
                  .attr('data-account-tip', each.id)
                  .children(...tipLines(each)),
              ),
            ),
      })
    }
    const card = (each: Chip) => {
      const full = each.exhausted || each.windows.some(QuotaSummary.isSpent)
      return h.article
        .key(each.id)
        .class(styles.card)
        .attr('data-account-card', each.id)
        .attr('data-limit', full && each.enabled ? '' : undefined)
        .attr('data-disabled', each.enabled ? undefined : '')
        .children(
          h.div
            .class(styles.cardBody)
            .attr('data-part', 'account-card-body')
            .children(
              h.div
                .class(styles.cardHead)
                .children(
                  mark(each),
                  h.p.class(styles.cardName).children(each.name),
                  ...(each.enabled ? [] : [h.span.class(styles.off).children('OFF')]),
                  ...(full && each.enabled ? [h.span.class(styles.badge).attr('data-part', 'account-limit').children('Limit reached')] : []),
                ),
              ...(each.windows.length === 0
                ? [
                    h.p.class(styles.unread).children(each.signedOut ? 'Sign in again' : 'Quota unavailable'),
                    h.p.class(styles.note).attr('data-part', 'account-unread').children(unreadWords(each)),
                  ]
                : each.windows.map(window => {
                    const spent = QuotaSummary.isSpent(window)
                    const reset = QuotaSummary.formatResetShort(window.resetsAt, model.now)
                    return h.div
                      .key(window.id)
                      .class(styles.window)
                      .attr('data-account-window', window.id)
                      .children(
                        h.span.class(spent ? styles.spentText : '').children(window.label),
                        h.span
                          .class(spent ? styles.spentText : styles.windowLeft)
                          .children(spent ? '0% left · limit reached' : `${Math.round(QuotaSummary.percentLeft(window))}% left`),
                        wideMeter(QuotaSummary.percentLeft(window), spent),
                        ...(reset === null
                          ? []
                          : [h.span.class(styles.span, spent ? styles.spentText : '').children(reset === 'now' ? 'Resetting now' : `Resets in ${reset}`)]),
                      )
                  })),
              ...(each.extra === null || !each.extra.enabled
                ? []
                : [
                    h.div
                      .class(styles.window)
                      .attr('data-part', 'account-extra')
                      .children(
                        h.span.children('Extra usage'),
                        h.span.class(styles.windowLeft).children(extraAmount(each.extra)),
                        ...((used: number | null) => (used === null ? [] : [wideMeter(used, used >= 100)]))(extraUsed(each.extra)),
                      ),
                  ]),
              ...(each.inUse ? [h.p.class(styles.note).children('In use by this thread')] : []),
              ...(each.working === 0 ? [] : [h.p.class(styles.note).children(workingWords(each.working))]),
              ...(each.checkedAt === null
                ? []
                : [h.p.class(styles.note).children(`Updated ${ago(each.checkedAt, model.now)} · ${new Date(each.checkedAt).toLocaleString()}`)]),
            ),
          h.div.class(styles.switchRow).children(
            h.button
              .attr('type', 'button')
              .attr('role', 'switch')
              .attr('aria-checked', String(each.enabled))
              .attr('aria-label', `Enable ${each.name}`)
              .attr('data-account-enable', each.id)
              .class(styles.switchTarget)
              .on('click', Message.ToggledEnabled({ account: each.id, enabled: !each.enabled }))
              .children(h.span.class(styles.track).attr('aria-hidden', 'true').attr('data-part', 'switch-track'), 'Enable account'),
          ),
        )
    }
    const target = model.chips.find(chip => chip.id === model.menuFor)
    const at = shown.findIndex(chip => chip.id === model.menuFor)
    const entries = [
      ...(target === undefined || model.thread === ''
        ? []
        : [
            target.chosen
              ? { value: 'release', label: 'Stop using it for this thread', disabled: false }
              : { value: 'use', label: 'Use this account for this thread', disabled: !target.enabled },
          ]),
      model.prefs.pinned.includes(model.menuFor) ? { value: 'unpin', label: 'Unpin from the status bar' } : { value: 'pin', label: 'Pin to the status bar' },
      { value: 'left', label: 'Move left', disabled: at <= 0 },
      { value: 'right', label: 'Move right', disabled: at === -1 || at >= shown.length - 1 },
      { value: 'hide', label: `Hide ${target?.name ?? 'this account'}` },
      { value: 'show-hidden', label: `Show all hidden (${hiddenCount})`, disabled: hiddenCount === 0 },
      { value: 'short-names', label: model.prefs.shortNames ? 'Hide short names' : 'Show short names' },
    ]
    const menu = Menu(h, {
      key: 'chip-menu',
      props: {
        open: model.menuOpen,
        id: 'account-chip-menu',
        triggerId: model.menuFor === '' ? null : chipId(model.menuFor),
        side: 'top',
        align: 'start',
        items: entries.map(entry => ({ value: entry.value, label: entry.label, disabled: entry.disabled === true })),
      },
      onEmit: {
        Picked: ({ value }) => Message.PickedChipAction({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: ({ open }) => Message.SettledChipMenu({ open }),
        RequestedOpen: () => Message.ToggledChipMenu({ open: true }),
        RequestedClose: () => Message.ToggledChipMenu({ open: false }),
      },
      view: parts =>
        h.div
          .class(styles.row)
          .attr('id', rowId)
          .attr('data-part', 'account-status')
          .children(
            ...shown.map(chip),
            // Every chip hidden: one quiet button brings them back, so the bar never loses its way to them.
            ...(shown.length === 0
              ? [
                  h.button
                    .attr('type', 'button')
                    .class(styles.chip)
                    .attr('data-part', 'account-hidden')
                    .on('click', Message.PickedChipAction({ value: 'show-hidden' }))
                    .children(`${hiddenCount} hidden`),
                ]
              : []),
            parts.positioner(h.div.class(styles.floating)).children(
              parts
                .popup(h.div.class(styles.menuPopup))
                .attr('aria-label', target === undefined ? 'Account chip' : `${target.name} chip`)
                .children(
                  ...entries.map(entry =>
                    parts.item({ element: h.div, value: entry.value }).class(styles.menuEntry).attr('data-chip-action', entry.value).children(entry.label),
                  ),
                ),
            ),
          ),
    })
    // The account cards: a popover in the top layer, against the row as DSH's opens against its strip.
    const cards = Popover(h, {
      key: 'account-cards',
      props: {
        open: model.open,
        id: 'account-cards',
        triggerId: model.cardsFor === '' ? null : chipId(model.cardsFor),
        anchor: rowId,
        side: 'top',
        align: 'start',
        sideOffset: 6,
        collisionPadding: 8,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Message.ClosedCards(),
        Settled: () => undefined,
      },
      view: popover => {
        const portal = popover.portal(h.dialog.class(styles.floating))
        return h.span.children(
          ...(portal === undefined
            ? []
            : [
                portal.children(
                  popover.positioner(h.div.class(styles.floating)).children(
                    popover
                      .popup(h.div.class(styles.popover))
                      .attr('aria-label', 'AI accounts')
                      .attr('data-part', 'account-cards')
                      .children(
                        h.div
                          .class(styles.cardsHead)
                          .children(
                            h.span.class(styles.cardsTitle).children('AI accounts'),
                            h.button
                              .attr('type', 'button')
                              .attr('aria-label', 'Add account')
                              .attr('aria-haspopup', 'dialog')
                              .attr('data-tip', 'Add account')
                              .attr('data-tip-side', 'bottom')
                              .attr('data-part', 'account-add')
                              .class(styles.addButton)
                              .on('click', Message.PressedAddAccount())
                              .children(h.span.class(panelGlyphs.plus).attr('aria-hidden', 'true')),
                          ),
                        ...model.chips.map(card),
                      ),
                  ),
                ),
              ]),
        )
      },
    })
    return h.div.class(styles.wrap).children(
      menu,
      cards,
      model.adding
        ? AddAccountChild(h, {
            key: 'add-account',
            props: { scope: 'account-status-add' },
            onEmit: event => Message.ClosedAddAccount({ added: event.added }),
          })
        : null,
    )
  },
})

/** The chips on Effect UI: the read goes through the page's connection. */
// `local`: the reads take this instance's `IslandParams` (its focused thread), never a sibling island's.
export const AccountStatus = AccountStatusNoDeps.pipe(
  Component.provide([LoadAccounts.layer, SetEnabled.layer, SavePrefs.layer, UseForThread.layer], { local: true }),
)

export default { component: AccountStatus, events: IslandEvents } satisfies IslandModule
