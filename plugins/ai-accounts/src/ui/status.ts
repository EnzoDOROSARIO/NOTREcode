import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Menu, MenuTrigger, Popover, Tooltip } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { BrandMarks } from '@maocode/web-plugin/provider-icon'
import { FocusedThread } from '@maocode/web-plugin/focused-thread'
import { Clock, Effect, Layer, Schema, Stream } from 'effect'
import {
  AccountKind,
  accountsDisable,
  accountsEnable,
  accountsList,
  accountsRefresh,
  accountsThread,
  accountsUseForThread,
  accountsWorking,
  ExtraUsage,
  QuotaWindow,
} from '../contracts.ts'
import { QuotaSummary } from '../quota-summary.ts'
import { panelGlyphs } from './panel-styles.ts'
import { TextKit } from '@maocode/runtime-contracts/text'
import { AccountRule, RuleWords } from './rule-words.ts'

/**
 * DSH's account chips in the status bar (`statusbar.items`), ported from `@dshfiles/ai-accounts`' `QuotaStatusLine`: one
 * segment per account in the person's order — the provider's mark, the short name, a thin meter of what is left of the
 * window that limits it, the percent and that window's reset. An account that is off stays in its place, dimmed, and
 * reads "off". Hovering a segment shows its card of every window with its reset day and time, and whether the focused
 * thread uses it; a press opens the account cards (every account) with each window's bar, the limit-reached state,
 * when it was read, extra usage and the Enable switch; a right click opens the chip menu. It draws the last recorded
 * quota (`accounts.list`, nothing spent) at once, and re-reads the stale ones (`accounts.refresh`, no tokens) at mount,
 * every minute and when the cards open; a focus switch to another thread reads the list again: it follows the page's focused thread (`FocusedThread`; a slot input's `threadId` wins), so a thread
 * switch keeps the chip mounted instead of drawing it again from nothing.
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
  /** The subscription plan its CLI names (`team`, `max`, `pro`), for the card's badge; `null` when none does. */
  plan: Schema.NullOr(Schema.String),
  /** The budget rules that hold its windows, each one sentence (`Keeps 10% of Weekly until Mon 09:00`). */
  rules: Schema.Array(Schema.Struct({ words: Schema.String, exhausted: Schema.Boolean })),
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
  /** A minute passed: the stale readings are re-read (`accounts.refresh` spends nothing on fresh ones). */
  Ticked: {},
  /** The budget rules on accounts, as sentences: read apart from the chips (budgets may be off). */
  LoadedRules: { rules: Schema.Array(AccountRule) },
  /** A press on a chip: the cards open against the bar, or close when they are open for that chip. */
  Clicked: { account: Schema.String },
  /** The cards asked to close: Escape, a press outside, focus leaving. */
  ClosedCards: {},
  /** The pointer rested on a chip (or focus reached it): its hover card shows. */
  Hovered: { account: Schema.String },
  Unhovered: { account: Schema.String },
  /**
   * A card's ⋯: its actions (turn the account on or off, its budgets, the AI accounts panel) unfold inside the card, so
   * the cards' own top layer stays open (a second popover would close it).
   */
  ToggledCardMenu: { account: Schema.String },
  PickedCardAction: { account: Schema.String, value: Schema.String },
  /** A card's Budgets: Settings › Budgets, where its rules are configured. */
  PressedBudgets: { account: Schema.String },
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

/**
 * The chips from one read of the accounts: `accounts.list` (the recorded readings, nothing spent) or `accounts.refresh`
 * (the same views once every stale account was re-read through its CLI; no tokens spent), with the working counts, the
 * focused thread's accounts and the chip preferences.
 */
const readChips = Effect.fn('account chips read')(function* (refresh: boolean) {
  const client = yield* KernelClient
  const given = (yield* IslandParams).threadId
  const focused = yield* FocusedThread
  const thread = given ?? focused.current()
  return yield* Effect.all([
    refresh ? client.invoke(accountsRefresh, {}) : client.invoke(accountsList, {}),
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
          plan: view.quota?.plan ?? view.auth?.plan ?? null,
          rules: [],
        })),
      }),
    ),
    // A status bar reports no errors: a read this page may not make is chips that are not there.
    Effect.orElseSucceed(() => Message.Failed()),
  )
})

const chipReader = Effect.fn('account chips reader')(function* (refresh: boolean) {
  const context = yield* Effect.context<KernelClient | IslandParams | FocusedThread>()
  return () => readChips(refresh).pipe(Effect.provide(context))
})

export class LoadAccounts extends Command.Service<LoadAccounts>()('ai-accounts-status/LoadAccounts', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(chipReader(false))
}

/**
 * `accounts.refresh`: the stale readings re-read (older than the plugin's quota TTL, or a window reset since), the fresh
 * ones left alone. Nothing else refreshes a reading while no turn routes (the background sweep is off by default), so
 * without it the bar showed a 6-day-old "limit reached" (owner round 35). A page without the operation keeps the list.
 */
export class RefreshAccounts extends Command.Service<RefreshAccounts>()('ai-accounts-status/RefreshAccounts', {
  args: {},
  success: Message,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(chipReader(true))
}

/**
 * The budget rules on accounts (`budgets.list`, by id), read on their own so the chips never wait on them. Each rule
 * becomes its sentence, keyed by the account it holds.
 */
export class LoadRules extends Command.Service<LoadRules>()('ai-accounts-status/LoadRules', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        RuleWords.read().pipe(
          Effect.provideService(KernelClient, client),
          Effect.map(rules => Message.LoadedRules({ rules })),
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

/** "Working for 2 threads": what the chip's count stands for, said in full. */
const workingWords = (count: number) => `Working for ${TextKit.plural({ count: count, one: 'thread' })}`

/** Why an account shows no numbers: signed out, or the reason its quota read left. */
const unreadWords = (chip: Chip) => {
  if (chip.signedOut) return 'Sign in again: run `mao accounts login` for this account.'
  return chip.reason ?? 'No quota reading yet: it appears once the account reports its usage.'
}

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
  plan: css.class({
    flex: 'none',
    paddingInline: 0.75,
    paddingBlock: 0.25,
    borderRadius: 'md',
    backgroundColor: 'bg-active',
    color: 'fg',
    fontSize: '2xs',
    fontWeight: 'medium',
  }),
  rules: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    margin: 0,
    paddingLeft: 0,
    listStyle: 'none',
    fontSize: 'xs',
    color: 'fg',
  }),
  // The card's last line: when it was read, its Budgets and its ⋯, where DSH kept the Enable switch.
  cardFoot: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    paddingTop: 0.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    '& > [data-part="account-updated"]': { flex: 1, minWidth: 0 },
  }),
  cardActions: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  footLink: css.class({
    flex: 'none',
    minHeight: '28px',
    paddingInline: 0.75,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'accent-ink',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&:focus-visible': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    touch: { minHeight: '44px' },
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
  /** The card whose ⋯ actions are unfolded, `''` for none. */
  cardMenu: Schema.String,
  /** The budget rules on accounts, as sentences (`LoadRules`). */
  rules: Schema.Array(AccountRule),
})

/** The add-account dialog the AI accounts panel opens too, loaded with the first press of +. */
export const AddAccountChild = Component.lazy('AddAccountDialog', () => import('./add-account.ts').then(module => module.AddAccountDialog))

/** A chip's provider mark, from the one brand set every page draws. */
const chipMark = <M>(h: Html.Tags<M>, each: Chip) =>
  BrandMarks.mark(h, { brand: BrandMarks.of({ kind: each.kind, provider: each.provider }) ?? 'key', size: 'sm', label: kindNames[each.kind] })

/** The bar is what is left, as DSH draws it: a full bar is a fresh window, an empty one a spent window. */
const wideMeter = <M>(h: Html.Tags<M>, left: number, full: boolean) =>
  h.span.class(styles.wideBar).children(
    h.span
      .class(styles.wideFill)
      .attr('data-full', full ? '' : undefined)
      .style({ width: `${left}%` }),
  )

/** `team` → `Team`: a plan as its badge reads. */
const planLabel = (plan: string) => `${plan.slice(0, 1).toUpperCase()}${plan.slice(1)}`

/**
 * One account as DSH's quota card draws it (owner round 18, r18-img10): the mark, the name, the plan badge and the
 * limit-reached badge; each window with what is left, its bar and its reset; extra usage; the budget rules that hold it
 * with Budgets to configure them; when it was read; and a ⋯ menu where the Enable switch was.
 */
const quotaCard = <M>(
  h: Html.Tags<M>,
  input: {
    readonly chip: Chip
    readonly now: number
    readonly menuOpen?: boolean
    readonly onMenu: (at: { readonly x: number; readonly y: number }) => M
    readonly onAction?: (value: string) => M
    readonly onBudgets: M
  },
) => {
  const each = input.chip
  const actions = [
    each.enabled ? { value: 'disable', label: 'Disable account' } : { value: 'enable', label: 'Enable account' },
    { value: 'budgets', label: 'Budgets…' },
    { value: 'panel', label: 'Open in AI accounts' },
  ]
  const onAction = input.onAction
  const full = each.exhausted || each.windows.some(window => QuotaSummary.isSpent(window, input.now))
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
              chipMark(h, each),
              h.p.class(styles.cardName).children(each.name),
              ...(each.enabled ? [] : [h.span.class(styles.off).children('OFF')]),
              ...(each.plan === null ? [] : [h.span.class(styles.plan).attr('data-part', 'account-plan').children(planLabel(each.plan))]),
              ...(full && each.enabled ? [h.span.class(styles.badge).attr('data-part', 'account-limit').children('Limit reached')] : []),
            ),
          ...(each.windows.length === 0
            ? [
                h.p.class(styles.unread).children(each.signedOut ? 'Sign in again' : 'Quota unavailable'),
                h.p.class(styles.note).attr('data-part', 'account-unread').children(unreadWords(each)),
              ]
            : each.windows.map(window => {
                const over = QuotaSummary.isOver(window, input.now)
                const spent = QuotaSummary.isSpent(window, input.now)
                const reset = QuotaSummary.formatResetShort(window.resetsAt, input.now)
                // A window whose reset passed reads nothing until the next reading: its old numbers are a period that is over.
                return h.div
                  .key(window.id)
                  .class(styles.window)
                  .attr('data-account-window', window.id)
                  .attr('data-over', over ? '' : undefined)
                  .children(
                    h.span.class(spent ? styles.spentText : '').children(window.label),
                    h.span
                      .class(spent ? styles.spentText : over ? '' : styles.windowLeft)
                      .children(over ? 'Reset' : spent ? '0% left · limit reached' : `${Math.round(QuotaSummary.percentLeft(window))}% left`),
                    wideMeter(h, over ? 0 : QuotaSummary.percentLeft(window), spent),
                    ...(window.resetsAt === null || reset === null
                      ? []
                      : [
                          h.span
                            .class(styles.span, spent ? styles.spentText : '')
                            .children(over ? `Reset ${QuotaSummary.resetClock(window.resetsAt)}` : `Resets in ${reset}`),
                        ]),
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
                    ...((used: number | null) => (used === null ? [] : [wideMeter(h, used, used >= 100)]))(extraUsed(each.extra)),
                  ),
              ]),
          ...(each.rules.length === 0
            ? []
            : [
                h.ul
                  .class(styles.rules)
                  .attr('data-part', 'account-rules')
                  .children(
                    ...each.rules.map(rule =>
                      h.li
                        .key(rule.words)
                        .class(rule.exhausted ? toneText.critical : '')
                        .attr('data-rule', rule.exhausted ? 'exhausted' : 'ok')
                        .children(rule.words),
                    ),
                  ),
              ]),
          ...(each.inUse ? [h.p.class(styles.note).children('In use by this thread')] : []),
          ...(each.working === 0 ? [] : [h.p.class(styles.note).children(workingWords(each.working))]),
        ),
      h.div.class(styles.cardFoot).children(
        h.span
          .class(styles.note)
          .attr('data-part', 'account-updated')
          .attr('data-tip', each.checkedAt === null ? undefined : TextKit.timestamp({ at: each.checkedAt }))
          .children(each.checkedAt === null ? 'Not read yet' : `Updated ${TextKit.age({ now: input.now, at: each.checkedAt, style: 'detail' })}`),
        h.button.attr('type', 'button').attr('data-part', 'account-budgets').class(styles.footLink).on('click', input.onBudgets).children('Budgets'),
        h.button
          .attr('type', 'button')
          .attr('aria-label', `${each.name} actions`)
          .attr('aria-haspopup', 'menu')
          .attr('data-account-card-menu', each.id)
          .attr('aria-expanded', String(input.menuOpen === true))
          .class(styles.addButton)
          .on('click', ({ x, y }) => input.onMenu({ x, y }))
          .children(h.span.class(panelGlyphs.more).attr('aria-hidden', 'true')),
      ),
      ...(input.menuOpen !== true || onAction === undefined
        ? []
        : [
            h.div
              .class(styles.cardActions)
              .attr('role', 'group')
              .attr('aria-label', `${each.name} actions`)
              .attr('data-part', 'account-card-actions')
              .children(
                ...actions.map(action =>
                  h.button
                    .key(action.value)
                    .attr('type', 'button')
                    .attr('data-card-action', action.value)
                    .class(styles.menuEntry)
                    .on('click', onAction(action.value))
                    .children(action.label),
                ),
              ),
          ]),
    )
}

/** The status bar's account card, for the pages and tests that draw one on its own. */
export class QuotaCard {
  static readonly card = quotaCard
}

/** One account's card data: what `QuotaCard.card` draws. */
export type QuotaChip = Chip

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
      cardMenu: '',
      rules: [],
    }).run(LoadAccounts.make(), LoadRules.make(), RefreshAccounts.make()),
  update: {
    Loaded: ($, { chips, now, thread, prefs }) => $.evolve({ chips, now, thread, prefs }),
    LoadedRules: ($, { rules }) => $.evolve({ rules }),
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
    Ticked: $ => $.run(RefreshAccounts.make()),
    Clicked: ($, { account }) =>
      $.model.open && $.model.cardsFor === account
        ? $.evolve({ open: false })
        : $.evolve({ open: true, cardsFor: account, tip: '' }).run(RefreshAccounts.make(), LoadRules.make()),
    ClosedCards: $ => $.evolve({ open: false, cardMenu: '' }),
    PressedAddAccount: $ => $.evolve({ open: false, adding: true, tip: '' }),
    ClosedAddAccount: ($, { added }) => (added === '' ? $.evolve({ adding: false }) : $.evolve({ adding: false }).run(LoadAccounts.make())),
    Hovered: ($, { account }) => ($.model.open || $.model.menuOpen ? $.evolve({}) : $.evolve({ tip: account })),
    Unhovered: ($, { account }) => ($.model.tip === account ? $.evolve({ tip: '' }) : $.evolve({})),
    ToggledCardMenu: ($, { account }) => $.evolve({ cardMenu: $.model.cardMenu === account ? '' : account }),
    PickedCardAction: ($, { account, value }) => {
      const closed = $.evolve({ cardMenu: '' })
      if (value === 'budgets')
        return closed.evolve({ open: false }).emit(IslandEvents.RunCommand({ command: 'settings.section', input: { section: 'plugin:budgets' } }))
      if (value === 'panel') return closed.evolve({ open: false }).emit(IslandEvents.OpenPanel({ kind: 'ai-accounts', params: { account } }))
      const enabled = value === 'enable'
      return closed.evolve({ chips: $.model.chips.map(chip => (chip.id === account ? { ...chip, enabled } : chip)) }).run(SetEnabled.make({ account, enabled }))
    },
    PressedBudgets: $ => $.evolve({ open: false }).emit(IslandEvents.RunCommand({ command: 'settings.section', input: { section: 'plugin:budgets' } })),
  },
  // A minute is the countdown's grain; the refresh re-reads only accounts whose reading outlived the plugin's quota TTL.
  subscriptions: () => [
    Subscription.make('tick', Stream.tick('60 seconds').pipe(Stream.map(() => Message.Ticked()))),
    Subscription.make('focused', Stream.unwrap(FocusedThread.use(focused => Effect.succeed(focused.switches(() => Message.Refreshed()))))),
  ],
  view: (h, model) => {
    const ordered = orderedChips(model.chips, model.prefs)
    const shown = ordered.filter(chip => !model.prefs.hidden.includes(chip.id))
    const hiddenCount = ordered.length - shown.length
    if (ordered.length === 0) return h.span([])
    const mark = (each: Chip) => chipMark(h, each)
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
                        ...model.chips.map(each =>
                          quotaCard(h, {
                            chip: {
                              ...each,
                              rules: model.rules.filter(rule => rule.account === each.id).map(rule => ({ words: rule.words, exhausted: rule.exhausted })),
                            },
                            now: model.now,
                            menuOpen: model.cardMenu === each.id,
                            onMenu: () => Message.ToggledCardMenu({ account: each.id }),
                            onAction: value => Message.PickedCardAction({ account: each.id, value }),
                            onBudgets: Message.PressedBudgets({ account: each.id }),
                          }),
                        ),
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
  Component.provide(
    [
      LoadAccounts.layer.pipe(Layer.provide(FocusedThread.layer)),
      RefreshAccounts.layer.pipe(Layer.provide(FocusedThread.layer)),
      FocusedThread.layer,
      LoadRules.layer,
      SetEnabled.layer,
      SavePrefs.layer,
      UseForThread.layer,
    ],
    { local: true },
  ),
)

export { Message as AccountStatusMessage }

export default { component: AccountStatus, events: IslandEvents } satisfies IslandModule
