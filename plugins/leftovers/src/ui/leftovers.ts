import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import { KindReport, Leftover, leftoversList, leftoversRemove, Outcome } from '../contracts.ts'

/**
 * Settings › Leftovers: what the installation no longer needs (`leftovers.list`), grouped by the owner that started it,
 * with Remove on the rows whose record proves the removal and, for every other row, the reason its owner refuses. Remove
 * asks first — one row, named with its detail — and then calls `leftovers.remove` once with that id; an id that
 * disappeared meanwhile comes back as Kept with the owner's own words, never as a silent success.
 *
 * It replaced `ui/leftovers.js`, a page module the plugin served from its `ui/` folder over `ui.module` and the page
 * evaluated on the page-module host (plans/17). It is an Effect UI island now: part of the page's tree, styled by YumCSS
 * tokens, loaded from the plugin's own `./ui/leftovers` export when a person opens the section.
 */

export const LeftoversMessage = UiSchema.TaggedEnum({
  Loaded: { items: Schema.Array(Leftover), kinds: Schema.Array(KindReport) },
  /** What the removal answered per id: removed, or the owner's refusal with what to do. */
  Removed: { outcomes: Schema.Array(Outcome) },
  /** A read or a removal this page may not make, or a server that does not serve the plugin. */
  Failed: { message: Schema.String },
  /** The row whose removal the page is asking about. */
  Asked: { id: Schema.String },
  Cancelled: {},
  /** The person confirmed: this is the one call, with the one id that was asked about. */
  Confirmed: {},
  Refreshed: {},
})

/** `leftovers.list`: the preview, read once at mount and again after every removal. */
export class LoadLeftovers extends Command.Service<LoadLeftovers>()('leftovers/Load', {
  args: {},
  success: LeftoversMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(leftoversList, {}).pipe(
          Effect.match({
            onSuccess: ({ items, kinds }) => LeftoversMessage.Loaded({ items: [...items], kinds: [...kinds] }),
            onFailure: error => LeftoversMessage.Failed({ message: `Leftovers could not be read (${describeError(error)}).` }),
          }),
        )
    }),
  )
}

/**
 * `leftovers.remove`, one id at a time: it is the destructive call, so the page only ever sends the id a person
 * confirmed, with `confirm: true`, and draws the owner's answer per id instead of assuming the removal happened.
 */
export class RemoveLeftovers extends Command.Service<RemoveLeftovers>()('leftovers/Remove', {
  args: { ids: Schema.Array(Schema.String) },
  success: LeftoversMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ ids }) =>
        client.invoke(leftoversRemove, { ids: [...ids], confirm: true }).pipe(
          Effect.match({
            onSuccess: ({ outcomes }) => LeftoversMessage.Removed({ outcomes: [...outcomes] }),
            onFailure: error => LeftoversMessage.Failed({ message: `Leftovers could not be removed (${describeError(error)}).` }),
          }),
        )
    }),
  )
}

const styles = {
  // The section fills the Settings panel's column, like every other plugin section.
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 2 }),
  header: css.class({ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }),
  headline: css.class({ flex: '1 1 auto', minWidth: 0, fontSize: 'md', fontWeight: 'medium' }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  // An owner's name heads its rows: a label, not a control, so it carries no press state.
  owner: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, margin: 0, fontSize: 'xs', fontWeight: 'medium', color: 'fg-muted' }),
  ownerGone: css.class({
    paddingInline: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'danger',
    borderRadius: 'full',
    color: 'danger-ink',
    fontSize: '2xs',
    fontWeight: 'medium',
  }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0, padding: 0, listStyle: 'none' }),
  // A row is a seat with an action at its end; a phone still gets its 44 px through the button, not the row.
  row: css.class({
    display: 'flex',
    alignItems: 'flex-start',
    gap: 2,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
  }),
  body: css.class({ flex: '1 1 0px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.5 }),
  title: css.class({ fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  detail: css.class({ margin: 0, fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  // Why the owner refuses, in the owner's words: never hidden behind a tooltip, never shortened.
  blocker: css.class({ margin: 0, fontSize: '2xs', color: 'danger-ink', overflowWrap: 'anywhere' }),
  when: css.class({ flex: '0 0 auto', fontFamily: 'mono', fontSize: '2xs', color: 'fg-muted' }),
  confirm: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'danger',
    borderRadius: 'md',
  }),
  confirmTitle: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  confirming: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, paddingInline: 1.5, listStyle: 'disc' }),
  confirmLine: css.class({ fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', gap: 1, flexWrap: 'wrap' }),
  outcomes: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  outcome: css.class({ margin: 0, fontSize: '2xs', overflowWrap: 'anywhere' }),
  kinds: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
}

/** The day a leftover became one, in every reader's browser: the date alone, never a time nobody can compare. */
const when = (since: number | null): string => (since === null ? '' : new Date(since).toISOString().slice(0, 10))

/** One owner's rows: the owner the record names, and whether that owner is provably gone. */
interface OwnerGroup {
  readonly key: string
  readonly label: string
  readonly gone: boolean
  readonly items: ReadonlyArray<Leftover>
}

/** The owner a leftover's record names: the group it falls in and the words the view draws for it. */
type OwnerName = Pick<OwnerGroup, 'key' | 'label'>

/**
 * Who started a leftover, in the words the TUI uses (`src/tui/leftovers.ts`): the thread whose work it serves first,
 * then a test run, then the pid, then the participant that ordered it, and "no recorded owner" for a record that
 * predates ownership. A doubt is never drawn as gone — `ownerGone` is the only thing that marks a row.
 */
const ownerOf = (item: Leftover): OwnerName => {
  const owner = item.owner
  if (owner === null) return { key: 'none', label: 'No recorded owner' }
  if (owner.thread !== null) return { key: `thread:${owner.thread}`, label: `Thread ${owner.thread}` }
  if (owner.test) return { key: 'test', label: 'A test run' }
  if (owner.pid !== null) return { key: `pid:${owner.pid}`, label: `pid ${owner.pid}` }
  if (owner.by !== null) return { key: `by:${owner.by.kind}:${owner.by.id}`, label: `${owner.by.kind} ${owner.by.id}` }
  return { key: 'unnamed', label: 'An owner it can no longer name' }
}

/** The preview's items grouped by owner, in the order the owner first appears: the list is the owner's, not the view's. */
const groupsOf = (items: ReadonlyArray<Leftover>): ReadonlyArray<OwnerGroup> => {
  const groups = new Map<string, { label: string; items: Array<Leftover> }>()
  for (const item of items) {
    const { key, label } = ownerOf(item)
    const group = groups.get(key) ?? { label, items: [] }
    group.items.push(item)
    groups.set(key, group)
  }
  return [...groups].map(([key, group]) => ({
    key,
    label: group.label,
    gone: group.items.some(item => item.ownerGone),
    items: group.items,
  }))
}

const LeftoversModel = Schema.Struct({
  items: Schema.Array(Leftover),
  kinds: Schema.Array(KindReport),
  /** The id a confirm step is asking about; null when no step is open. */
  pending: Schema.NullOr(Schema.String),
  /** What the last removal answered per id: removed, or the owner's refusal. */
  outcomes: Schema.Array(Outcome),
  /** True while a call this page made is in flight, so no row offers a second press. */
  busy: Schema.Boolean,
  /** Why the last read or removal failed, in one line with what to do next. */
  error: Schema.String,
  /** False before the first answer, so an empty preview is never drawn as "nothing to remove". */
  loaded: Schema.Boolean,
})

const titleOf = (items: ReadonlyArray<Leftover>, id: string): string => items.find(item => item.id === id)?.title ?? id

const LeftoversDef = Html.component({ name: 'LeftoversSettings', model: LeftoversModel, message: LeftoversMessage, events: IslandEvents })

export const LeftoversNoDeps = LeftoversDef.make({
  init: $ => $.set({ items: [], kinds: [], pending: null, outcomes: [], busy: false, error: '', loaded: false }).run(LoadLeftovers.make()),
  update: {
    Loaded: ($, { items, kinds }) => $.evolve({ items: [...items], kinds: [...kinds], loaded: true, busy: false, error: '', pending: null }),
    // The preview the removal asked from is stale the moment it answers: one re-read, and the outcome stays visible.
    Removed: ($, { outcomes }) => $.evolve({ outcomes: [...outcomes], pending: null, busy: false, error: '' }).run(LoadLeftovers.make()),
    Failed: ($, { message }) => $.evolve({ error: message, busy: false, pending: null }),
    Asked: ($, { id }) => $.evolve({ pending: id, error: '' }),
    Cancelled: $ => $.evolve({ pending: null }),
    Confirmed: $ => ($.model.pending === null ? $.evolve({ busy: false }) : $.evolve({ busy: true }).run(RemoveLeftovers.make({ ids: [$.model.pending] }))),
    Refreshed: $ => $.evolve({ busy: true, error: '' }).run(LoadLeftovers.make()),
  },
  view: (h, model) => {
    const groups = groupsOf(model.items)
    const removable = model.items.filter(item => item.removable)
    const unread = model.kinds.filter(kind => kind.state !== 'ok' || kind.message !== null)
    const pending = model.pending === null ? undefined : model.items.find(item => item.id === model.pending)
    const row = (item: Leftover) =>
      h.li
        .key(item.id)
        .attr('data-leftover', item.id)
        .class(styles.row)
        .children(
          h.div.class(styles.body).children(
            h.span.class(styles.title).children(item.title),
            h.p.class(styles.detail).children(`${item.kind} · ${item.detail}`),
            // The owner's own refusal: the row is a leftover nobody can remove yet, and this says what to do first.
            item.blocker === null ? [] : h.p.class(styles.blocker).attr('data-leftover-blocker', '').children(item.blocker),
            // Marked, not implied: a leftover whose owner is gone is the first thing to remove.
            item.ownerGone ? h.span.class(styles.ownerGone).attr('data-leftover-owner-gone', '').children('owner gone') : [],
          ),
          h.span.class(styles.when).children(when(item.since)),
          // Only the rows whose record proves the removal offer it; every other row says why above.
          item.removable
            ? Button(h, { props: { disabled: model.busy }, onPress: LeftoversMessage.Asked({ id: item.id }) })
                .attr('data-leftover-action', 'remove')
                .attr('aria-label', `Remove ${item.title}`)
                .class(buttonClasses.danger)
                .children('Remove')
            : [],
        )
    return h.section
      .attr('data-leftovers-settings', 'section')
      .attr('aria-label', 'Leftovers')
      .class(classes(settingsPanel, styles.section))
      .children(
        h.div.class(styles.header).children(
          h.strong.class(styles.headline).children(!model.loaded ? 'Leftovers…' : `${model.items.length} leftover(s)`),
          Button(h, { props: { disabled: model.busy || model.pending !== null }, onPress: LeftoversMessage.Refreshed() })
            .attr('data-leftovers-action', 'refresh')
            .class(buttonClasses.ghostSm)
            .children(model.busy ? 'Refreshing…' : 'Refresh'),
        ),
        model.error === '' ? [] : h.p.attr('role', 'alert').class(classes(settingsNote, inlineError)).children(model.error),
        // One row, named with its detail: what goes is what a person read before pressing.
        pending === undefined
          ? []
          : h.div
              .attr('data-leftovers-confirm', '')
              .attr('role', 'group')
              .attr('aria-label', `Remove ${pending.title}`)
              .class(styles.confirm)
              .children(
                h.p.class(styles.confirmTitle).children('Remove this leftover? This cannot be undone.'),
                h.ul
                  .class(styles.confirming)
                  .children(
                    h.li.key(pending.id).class(styles.confirmLine).children(`${pending.title} — ${pending.detail}`),
                    pending.blocker === null ? [] : h.li.class(styles.confirmLine).children(pending.blocker),
                  ),
                h.div.class(styles.actions).children(
                  Button(h, { props: { disabled: model.busy }, onPress: LeftoversMessage.Cancelled() })
                    .attr('data-leftovers-confirm-action', 'cancel')
                    .class(buttonClasses.ghostSm)
                    .children('Cancel'),
                  Button(h, { props: { disabled: model.busy }, onPress: LeftoversMessage.Confirmed() })
                    .attr('data-leftovers-confirm-action', 'remove')
                    .class(buttonClasses.danger)
                    .children(model.busy ? 'Removing…' : 'Remove 1'),
                ),
              ),
        model.outcomes.length === 0
          ? []
          : h.div.class(styles.outcomes).children(
              ...model.outcomes.map(outcome =>
                h.p
                  .key(outcome.id)
                  .attr('data-leftover-outcome', outcome.removed ? 'removed' : 'kept')
                  .class(styles.outcome)
                  .children(`${outcome.removed ? 'Removed' : 'Kept'} ${titleOf(model.items, outcome.id)}: ${outcome.message}`),
              ),
            ),
        !model.loaded
          ? []
          : model.items.length === 0
            ? h.p.class(settingsNote).attr('data-leftovers-empty', '').children('Nothing to remove.')
            : h.div
                .attr('data-leftovers-groups', '')
                .class(styles.section)
                .children(
                  ...groups.map(group =>
                    h.div
                      .key(group.key)
                      .attr('data-leftover-owner', group.key)
                      .class(styles.group)
                      .children(
                        h.h3
                          .class(styles.owner)
                          .children(
                            group.label,
                            h.span.class(settingsNote).children(` · ${group.items.length}`),
                            group.gone ? h.span.class(styles.ownerGone).children('owner gone') : [],
                          ),
                        h.ul.class(styles.list).children(...group.items.map(row)),
                      ),
                  ),
                ),
        model.loaded && model.items.length > 0 && removable.length === 0
          ? h.p
              .class(settingsNote)
              .attr('data-leftovers-none-removable', '')
              .children('Nothing here is removable yet; the blockers above say what to do first.')
          : [],
        // Never hidden: a kind with no owner, or one that failed to read, would otherwise look like an empty preview. A
        // kind that read cleanly says nothing here — its rows are above.
        unread.length > 0
          ? h.div.class(styles.kinds).children(
              ...unread.map(kind =>
                h.p
                  .key(kind.kind)
                  .attr('data-kind', kind.kind)
                  .attr('data-kind-state', kind.state)
                  .class(settingsNote)
                  .children(`${kind.kind} · ${kind.state} · ${String(kind.count)}${kind.message === null ? '' : `: ${kind.message}`}`),
              ),
            )
          : [],
      )
  },
})

/** The section on Effect UI: every read and the removal go through the page's own connection, as the kernel checks it. */
export const Leftovers = LeftoversNoDeps.pipe(Component.provide([LoadLeftovers.layer, RemoveLeftovers.layer]))

/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const LeftoversEvents = IslandEvents

export default { component: Leftovers, events: LeftoversEvents } satisfies IslandModule
