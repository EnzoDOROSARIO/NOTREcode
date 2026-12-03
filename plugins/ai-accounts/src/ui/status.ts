import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { Clock, Effect, Schema, Stream } from 'effect'
import { accountsList, accountsWorking, QuotaWindow } from '../contracts.ts'

/**
 * DSH's account chips in the status bar (`statusbar.items`): one per enabled account, its initials, a bar for the
 * window closest to its limit, the percent and the time to its reset. The tooltip lists every window; a press opens the
 * account cards with each window's bar and reset, the limit-reached state and extra usage. It reads the last recorded
 * quota (`accounts.list`), which spends nothing, at mount, every minute and when the popover opens.
 */

const Chip = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  windows: Schema.Array(QuotaWindow),
  extra: Schema.NullOr(Schema.String),
  /** How many threads it works for right now (`accounts.working`). */
  working: Schema.Number,
})
type Chip = typeof Chip.Type

const Message = UiSchema.TaggedEnum({
  Loaded: { chips: Schema.Array(Chip), now: Schema.Number },
  Failed: {},
  Refreshed: {},
  Clicked: {},
})

class LoadAccounts extends Command.Service<LoadAccounts>()('ai-accounts-status/LoadAccounts', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.all([
          client.invoke(accountsList, { enabled: true }),
          // The count is a nicety: a server that cannot say leaves it out rather than hiding the quota.
          client.invoke(accountsWorking, {}).pipe(Effect.orElseSucceed(() => [])),
          Clock.currentTimeMillis,
        ]).pipe(
          Effect.map(([views, working, now]) =>
            Message.Loaded({
              now,
              chips: views.map(view => ({
                id: view.account.id,
                name: view.account.displayName,
                windows: view.quota?.windows ?? [],
                extra:
                  view.quota?.extraUsage?.enabled === true && view.quota.extraUsage.usedPercent !== null
                    ? `Extra usage ${Math.round(view.quota.extraUsage.usedPercent)}%`
                    : null,
                working: working.find(entry => entry.account === view.account.id)?.threads.length ?? 0,
              })),
            }),
          ),
          // A status bar reports no errors: a read this page may not make is chips that are not there.
          Effect.orElseSucceed(() => Message.Failed()),
        )
    }),
  )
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

const percent = (window: typeof QuotaWindow.Type) => Math.round(window.usedPercent)

/** "Working for 2 threads": what the chip's count stands for, said in full. */
const workingWords = (count: number) => `Working for ${count} ${count === 1 ? 'thread' : 'threads'}`

const describe = (chip: Chip, now: number) =>
  [
    chip.name,
    ...(chip.working === 0 ? [] : [workingWords(chip.working)]),
    ...chip.windows.map(window => `${window.label}: ${percent(window)}%${window.resetsAt === null ? '' : ` · resets in ${until(window.resetsAt, now)}`}`),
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
    // The status row sits at the foot of the sidebar, which clips: the cards stay inside its width.
    width: 'min(264px, 92vw)',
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
  card: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, padding: 1, borderRadius: 'md', backgroundColor: 'bg' }),
  cardName: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', color: 'fg' }),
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
  },
  // A minute is the countdown's grain: the reading itself changes when a turn records it, so this costs one cheap read.
  subscriptions: () => [Subscription.make('tick', Stream.tick('60 seconds').pipe(Stream.map(() => Message.Refreshed())))],
  view: (h, model) => {
    if (model.chips.length === 0) return h.span([])
    const meter = (window: typeof QuotaWindow.Type | undefined, wide: boolean) =>
      h.span.class(wide ? styles.wideBar : bar).children(
        h.span
          .class(fill)
          .attr('data-full', window !== undefined && window.usedPercent >= 100 ? '' : undefined)
          .style({ width: `${Math.min(100, window?.usedPercent ?? 0)}%` }),
      )
    const chip = (each: Chip) => {
      const window = binding(each)
      const full = window !== undefined && window.usedPercent >= 100
      return h.button
        .key(each.id)
        .attr('type', 'button')
        .attr('data-account-chip', each.id)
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
                  ? h.span.class(styles.limit).children(`limit · ${until(window.resetsAt, model.now)}`)
                  : h.span.children(`${percent(window)}%${window.resetsAt === null ? '' : ` · ${until(window.resetsAt, model.now)}`}`),
              ]),
          ...(each.working === 0
            ? []
            : [h.span.class(styles.working).attr('data-part', 'account-working').attr('aria-label', workingWords(each.working)).children(`${each.working}`)]),
        )
    }
    const card = (each: Chip) =>
      h.div
        .key(each.id)
        .class(styles.card)
        .attr('data-account-card', each.id)
        .children(
          h.p.class(styles.cardName).children(each.name),
          ...(each.working === 0 ? [] : [h.p.class(styles.note).children(workingWords(each.working))]),
          ...(each.windows.length === 0
            ? [h.p.class(styles.note).children('No quota reading yet: it appears after the account runs a turn.')]
            : each.windows.map(window =>
                h.div
                  .key(window.id)
                  .class(styles.window)
                  .children(
                    h.span.children(window.label),
                    h.span.children(
                      window.usedPercent >= 100
                        ? `Limit reached${window.resetsAt === null ? '' : ` · resets in ${until(window.resetsAt, model.now)}`}`
                        : `${percent(window)}%${window.resetsAt === null ? '' : ` · resets in ${until(window.resetsAt, model.now)}`}`,
                    ),
                    meter(window, true),
                  ),
              )),
          ...(each.extra === null ? [] : [h.p.class(styles.note).children(each.extra)]),
        )
    return h.div
      .class(styles.row)
      .attr('data-part', 'account-status')
      .children(
        ...model.chips.map(chip),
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
export const AccountStatus = AccountStatusNoDeps.pipe(Component.provide([LoadAccounts.layer]))

export default { component: AccountStatus, events: IslandEvents } satisfies IslandModule
