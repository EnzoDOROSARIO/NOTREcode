import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { Clock, Effect, Schema, Stream } from 'effect'
import { accountsDisable, accountsEnable, accountsList, accountsThread, accountsWorking, QuotaWindow } from '../contracts.ts'

/**
 * DSH's account chips in the status bar (`statusbar.items`): one per enabled account, its initials, a bar of what is
 * left of the window closest to its limit, the percent left and the time to its reset. The tooltip lists every window
 * with its reset day and time and says which account the focused thread uses; a press opens the account cards (every
 * account, enabled or not) with each window's bar, the limit-reached state, when it was read, extra usage and the
 * Enable toggle. It reads the last recorded quota (`accounts.list`), which spends nothing, at mount, every minute and
 * when the cards open. The slot hands it the focused thread (`IslandParams.threadId`).
 */

const Chip = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  windows: Schema.Array(QuotaWindow),
  extra: Schema.NullOr(Schema.String),
  /** How many threads it works for right now (`accounts.working`). */
  working: Schema.Number,
  enabled: Schema.Boolean,
  /** Routing skips it until a reset: a plan window is spent. */
  exhausted: Schema.Boolean,
  /** When the quota was last read; `null` before the first reading. */
  checkedAt: Schema.NullOr(Schema.Number),
  /** The focused thread's turns were last routed to it (`accounts.thread`). */
  inUse: Schema.Boolean,
})
type Chip = typeof Chip.Type

const Message = UiSchema.TaggedEnum({
  Loaded: { chips: Schema.Array(Chip), now: Schema.Number },
  Failed: {},
  Refreshed: {},
  Clicked: {},
  /** A card's Enable toggle: the owner turns an account on or off for routing. */
  ToggledEnabled: { account: Schema.String, enabled: Schema.Boolean },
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
          Clock.currentTimeMillis,
        ]).pipe(
          Effect.map(([views, working, routed, now]) =>
            Message.Loaded({
              now,
              chips: views.map(view => ({
                id: view.account.id,
                name: view.account.displayName,
                windows: view.quota?.windows ?? [],
                extra: extraOf(view.quota?.extraUsage ?? null),
                working: working.find(entry => entry.account === view.account.id)?.threads.length ?? 0,
                enabled: view.account.enabled,
                exhausted: view.quota?.exhausted === true,
                checkedAt: view.quota?.checkedAt ?? null,
                inUse: routed.accounts.some(entry => entry.account === view.account.id),
              })),
            }),
          ),
          // A status bar reports no errors: a read this page may not make is chips that are not there.
          Effect.orElseSucceed(() => Message.Failed()),
        )
    }),
  )
}

/** The card's Enable toggle: `accounts.enable` or `accounts.disable`, then the cards read again. */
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
          // A page that may not change accounts keeps the toggle where it was: the read that follows shows the truth.
          Effect.orElseSucceed(() => Message.Refreshed()),
        )
    }),
  )
}

/** DSH's \"0,00 € of 200,00 €\" line, or the percent when the provider reports no amounts. */
const extraOf = (
  extra: {
    readonly enabled: boolean
    readonly usedPercent: number | null
    readonly used: number | null
    readonly monthlyLimit: number | null
    readonly currency: string | null
  } | null,
) => {
  if (extra === null || !extra.enabled) return null
  if (extra.used !== null && extra.monthlyLimit !== null) {
    const money = (value: number) =>
      extra.currency === null ? value.toFixed(2) : new Intl.NumberFormat(undefined, { style: 'currency', currency: extra.currency }).format(value)
    return `Extra usage: ${money(extra.used)} of ${money(extra.monthlyLimit)}`
  }
  return extra.usedPercent === null ? 'Extra usage on' : `Extra usage: ${Math.round(extra.usedPercent)}% of the cap`
}

/** `CA` for "Claude Alex", `C` for "Codex": the chip's short name, as DSH draws it. */
const initials = (name: string) =>
  name
    .split(/[\s._-]+/u)
    .filter(word => word !== '')
    .slice(0, 3)
    .map(word => word[0]?.toUpperCase() ?? '')
    .join('')

/** The window that limits the account first: the fullest one that is not a single model's allowance. */
const binding = (chip: Chip) => chip.windows.filter(window => window.kind !== 'model').toSorted((a, b) => b.usedPercent - a.usedPercent)[0] ?? chip.windows[0]

/** `6d 9h`, `2h 05m`, `12m`: how long until a window resets. */
const until = (resetsAt: number | null, now: number) => {
  if (resetsAt === null) return ''
  const minutes = Math.max(0, Math.round((resetsAt - now) / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** What is left of a window, as DSH says it: \"63% left\". */
const left = (window: typeof QuotaWindow.Type) => Math.max(0, Math.round(100 - window.usedPercent))
const spent = (window: typeof QuotaWindow.Type) => window.usedPercent >= 100

/** \"Thu 02:10\": the reset's day and time, in the reader's locale. */
const resetDay = (resetsAt: number) => new Date(resetsAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })

/** \"just now\", \"5m ago\", \"3h ago\": how old a reading is. */
const ago = (at: number, now: number) => {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`
}

/** One window in words: \"Weekly limit: 91% left · resets in 6d 7h · Wed 08:00\". */
const windowLine = (window: typeof QuotaWindow.Type, now: number) =>
  `${window.label}: ${spent(window) ? '0% left · limit reached' : `${left(window)}% left`}${
    window.resetsAt === null ? '' : ` · resets in ${until(window.resetsAt, now)} · ${resetDay(window.resetsAt)}`
  }`

/** "Working for 2 threads": what the chip's count stands for, said in full. */
const workingWords = (count: number) => `Working for ${count} ${count === 1 ? 'thread' : 'threads'}`

const describe = (chip: Chip, now: number) =>
  [
    chip.name,
    ...chip.windows.map(window => windowLine(window, now)),
    ...(chip.inUse ? ['In use by this thread'] : []),
    ...(chip.working === 0 ? [] : [workingWords(chip.working)]),
  ].join('\n')

const bar = css.class({
  position: 'relative',
  flex: 'none',
  width: '28px',
  height: '4px',
  borderRadius: 'full',
  backgroundColor: 'bg-active',
  overflow: 'hidden',
})
const fill = css.class({
  position: 'absolute',
  insetBlock: 0,
  left: 0,
  borderRadius: 'full',
  backgroundColor: 'fg-muted',
  '&[data-full]': { backgroundColor: 'danger-ink' },
})

const styles = {
  row: css.class({ position: 'relative', display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }),
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { minHeight: '44px' },
  }),
  name: css.class({ fontWeight: 'semibold', color: 'fg' }),
  // The threads it works for now: a small count beside the quota, the words in its label.
  working: css.class({
    minWidth: '16px',
    paddingInline: 0.5,
    borderRadius: 'full',
    backgroundColor: 'accent-subtle',
    color: 'accent-ink',
    textAlign: 'center',
  }),
  limit: css.class({ color: 'danger-ink', fontWeight: 'medium' }),
  popover: css.class({
    position: 'absolute',
    zIndex: '10',
    left: 0,
    bottom: 'calc(100% + 4px)',
    boxSizing: 'border-box',
    width: 'min(340px, 92vw)',
    maxHeight: '70vh',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
  }),
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    padding: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    // A spent account's card is tinted, as DSH's is; a disabled one steps back.
    '&[data-limit]': { borderColor: 'danger-ink', backgroundColor: 'danger-subtle' },
    '&[data-disabled]': { opacity: 0.6 },
  }),
  cardHead: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  cardName: css.class({ flex: 1, minWidth: 0, margin: 0, fontSize: 'sm', fontWeight: 'medium', color: 'fg' }),
  badge: css.class({ flex: 'none', paddingInline: 1, borderRadius: 'full', backgroundColor: 'danger-ink', color: 'bg', fontSize: 'xs', fontWeight: 'medium' }),
  spentText: css.class({ color: 'danger-ink', fontWeight: 'medium' }),
  // The card's Enable toggle: the settings' switch, a 32 × 18 track in a 32 px (44 on a phone) target.
  switchTarget: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    '&[aria-checked="true"]': { color: 'fg' },
    phone: { minHeight: '44px' },
  }),
  track: css.class({
    position: 'relative',
    flex: 'none',
    width: '32px',
    height: '18px',
    borderRadius: 'full',
    backgroundColor: 'border-strong',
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
    },
    '[aria-checked="true"] > &': { backgroundColor: 'control-on', '&::after': { transform: 'translateX(14px)' } },
  }),
  window: css.class({ display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', columnGap: 1, rowGap: 0.25, fontSize: 'xs', color: 'fg-muted' }),
  wideBar: css.class({ gridColumn: '1 / -1', position: 'relative', height: '6px', borderRadius: 'full', backgroundColor: 'bg-active', overflow: 'hidden' }),
  note: css.class({ margin: 0, fontSize: 'xs', color: 'fg-muted' }),
}

const Model = Schema.Struct({ chips: Schema.Array(Chip), now: Schema.Number, open: Schema.Boolean })

const StatusDef = Html.component({ name: 'AccountStatus', model: Model, message: Message, events: IslandEvents })

export const AccountStatusNoDeps = StatusDef.make({
  init: $ => $.set({ chips: [], now: 0, open: false }).run(LoadAccounts.make()),
  update: {
    Loaded: ($, { chips, now }) => $.evolve({ chips, now }),
    Failed: $ => $.evolve({ chips: [], open: false }),
    Refreshed: $ => $.run(LoadAccounts.make()),
    Clicked: $ => $.evolve({ open: !$.model.open }).run(LoadAccounts.make()),
    ToggledEnabled: ($, { account, enabled }) =>
      $.evolve({ chips: $.model.chips.map(chip => (chip.id === account ? { ...chip, enabled } : chip)) }).run(SetEnabled.make({ account, enabled })),
  },
  // A minute is the countdown's grain: the reading itself changes when a turn records it, so this costs one cheap read.
  subscriptions: () => [Subscription.make('tick', Stream.tick('60 seconds').pipe(Stream.map(() => Message.Refreshed())))],
  view: (h, model) => {
    const shown = model.chips.filter(chip => chip.enabled)
    if (shown.length === 0) return h.span([])
    // The bar is what is left, as DSH draws it: a full bar is a fresh window, an empty one a spent window.
    const meter = (window: typeof QuotaWindow.Type | undefined, wide: boolean) =>
      h.span.class(wide ? styles.wideBar : bar).children(
        h.span
          .class(fill)
          .attr('data-full', window !== undefined && spent(window) ? '' : undefined)
          .style({ width: `${window === undefined ? 0 : left(window)}%` }),
      )
    const chip = (each: Chip) => {
      const window = binding(each)
      const full = each.exhausted || (window !== undefined && spent(window))
      return h.button
        .key(each.id)
        .attr('type', 'button')
        .attr('data-account-chip', each.id)
        .attr('data-in-use', each.inUse ? '' : undefined)
        .attr('title', describe(each, model.now))
        .attr('aria-expanded', model.open ? 'true' : 'false')
        .class(styles.chip)
        .on('click', Message.Clicked())
        .children(
          h.span.class(styles.name).children(initials(each.name)),
          ...(window === undefined
            ? []
            : [
                meter(window, false),
                full
                  ? h.span.class(styles.limit).children(`limit${window.resetsAt === null ? '' : ` · ${until(window.resetsAt, model.now)}`}`)
                  : h.span.children(`${left(window)}%${window.resetsAt === null ? '' : ` · ${until(window.resetsAt, model.now)}`}`),
              ]),
          ...(each.working === 0
            ? []
            : [h.span.class(styles.working).attr('data-part', 'account-working').attr('aria-label', workingWords(each.working)).children(`${each.working}`)]),
        )
    }
    const card = (each: Chip) => {
      const full = each.exhausted || each.windows.some(spent)
      return h.div
        .key(each.id)
        .class(styles.card)
        .attr('data-account-card', each.id)
        .attr('data-limit', full && each.enabled ? '' : undefined)
        .attr('data-disabled', each.enabled ? undefined : '')
        .children(
          h.div
            .class(styles.cardHead)
            .children(
              h.p.class(styles.cardName).children(each.name),
              ...(full ? [h.span.class(styles.badge).attr('data-part', 'account-limit').children('Limit reached')] : []),
            ),
          ...(each.inUse ? [h.p.class(styles.note).children('In use by this thread')] : []),
          ...(each.working === 0 ? [] : [h.p.class(styles.note).children(workingWords(each.working))]),
          ...(each.windows.length === 0
            ? [h.p.class(styles.note).children('No quota reading yet: it appears after the account runs a turn.')]
            : each.windows.map(window =>
                h.div
                  .key(window.id)
                  .class(styles.window)
                  .children(
                    h.span.class(spent(window) ? styles.spentText : '').children(window.label),
                    h.span.class(spent(window) ? styles.spentText : '').children(spent(window) ? '0% left · limit reached' : `${left(window)}% left`),
                    meter(window, true),
                    ...(window.resetsAt === null
                      ? []
                      : [h.span.class(spent(window) ? styles.spentText : '').children(`Resets in ${until(window.resetsAt, model.now)}`)]),
                  ),
              )),
          ...(each.extra === null ? [] : [h.p.class(styles.note).children(each.extra)]),
          ...(each.checkedAt === null
            ? []
            : [h.p.class(styles.note).children(`Updated ${ago(each.checkedAt, model.now)} · ${new Date(each.checkedAt).toLocaleString()}`)]),
          h.button
            .attr('type', 'button')
            .attr('role', 'switch')
            .attr('aria-checked', String(each.enabled))
            .attr('data-account-enable', each.id)
            .class(styles.switchTarget)
            .on('click', Message.ToggledEnabled({ account: each.id, enabled: !each.enabled }))
            .children(h.span.class(styles.track).attr('aria-hidden', 'true'), 'Enable account'),
        )
    }
    return h.div
      .class(styles.row)
      .attr('data-part', 'account-status')
      .children(
        ...shown.map(chip),
        ...(model.open
          ? [
              h.div
                .attr('role', 'group')
                .attr('aria-label', 'AI accounts')
                .attr('data-part', 'account-cards')
                .class(styles.popover)
                .children(...model.chips.map(card)),
            ]
          : []),
      )
  },
})

/** The chips on Effect UI: the read goes through the page's connection. */
// `local`: the reads take this instance's `IslandParams` (its focused thread), never a sibling island's.
export const AccountStatus = AccountStatusNoDeps.pipe(Component.provide([LoadAccounts.layer, SetEnabled.layer], { local: true }))

export default { component: AccountStatus, events: IslandEvents } satisfies IslandModule
