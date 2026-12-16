import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, phoneTargets } from '@notrecode/web-plugin/design'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { describeError } from '@notrecode/web-plugin/errors'
import { Link } from '@notrecode/web-plugin/link'
import { Effect, Schema } from 'effect'
import { type ReviewSummary, reviewsList } from '../contracts.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * The pending-reviews panel (`plans/work/plugin-ui.md` §4, row G `reviews`): every review waiting for a decision, with
 * the thread it reviews and how long it has waited, and Enter (or a click) opening that thread's Review panel. An
 * Effect UI island: it reads through the page's connection, and `ui-metadata.ts` gives the shell its panel kind.
 *
 * It lists and navigates only. Accept, request changes and reject stay in the Review panel (`review`, the app island
 * parameterized by `threadId`) and stay human-only (`reviews.accept` and its siblings are guarded by `Humans.only`), so
 * this panel draws no decision button: a list you can decide from would put a one-click accept under a stray Enter.
 *
 * The read is `reviews.list { status: 'pending' }`: a decided review is the Review panel's business, not a row here.
 * The count in the panel title is the number of rows this read answered — never a claim about a read that failed.
 */

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour

/** How many waiting reviews one read asks for: more than a person pages through, and the store's own ceiling is 500. */
const pageSize = 50

/** The app island this panel opens: one thread's change set (`apps/web/src/web/effect-ui/islands.ts`, entry `review`). */
const reviewPanelKind = 'review'

export const PendingReviewsMessage = UiSchema.TaggedEnum({
  // The operation's own output: a row is exactly what `reviews.list` answers, never a copy that can drift.
  Loaded: { rows: reviewsList.output, now: Schema.Number },
  ClickedOpen: { threadId: Schema.String, intent: Schema.optionalKey(Schema.Literals(['current', 'newTab', 'split'])) },
  Failed: { message: Schema.String },
})

/** `reviews.list { status: 'pending' }`: the reviews a person still has to decide, newest first. */
export class LoadPendingReviews extends Command.Service<LoadPendingReviews>()('reviews-island/LoadPendingReviews', {
  args: {},
  success: PendingReviewsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(reviewsList, { status: 'pending', limit: pageSize }).pipe(
          // The read's own clock reading rides the answer, so every row's age is drawn from one moment.
          Effect.match({
            onSuccess: rows => PendingReviewsMessage.Loaded({ rows, now: WallClock.currentTimeMillis() }),
            onFailure: error => PendingReviewsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  row: css.class({ margin: 0, '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  open: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 0.5,
    width: '100%',
    paddingBlock: 1.5,
    paddingInline: 2,
    textAlign: 'left',
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    _hover: { backgroundColor: 'bg-hover' },
  }),
  thread: css.class({ fontSize: 'md', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
}

const PendingReviewsModel = Schema.Struct({
  rows: reviewsList.output,
  /** The clock reading the last answer carried: each row's age is drawn from it, never from `WallClock.currentTimeMillis()` in a view. */
  now: Schema.Number,
  /** Whether a read answered: before it does, no count and no empty state claim there is nothing waiting. */
  loaded: Schema.Boolean,
  error: Schema.String,
})

type PendingReviewsModel = typeof PendingReviewsModel.Type
type PendingReviewRow = ReviewSummary

const PendingReviewsDef = Html.component({ name: 'PendingReviews', model: PendingReviewsModel, message: PendingReviewsMessage, events: IslandEvents })

/** How long a review has waited: `5 min`, `2 h`, `3 d`, all from the one reading the answer carried. */
const waited = (at: number, now: number): string => {
  const ms = Math.max(0, now - at)
  if (ms < minute) return 'less than a minute'
  if (ms < hour) return `${Math.floor(ms / minute)} min`
  if (ms < day) return `${Math.floor(ms / hour)} h`
  return `${Math.floor(ms / day)} d`
}

/** What the row says under its thread: the agent whose work waits, its mode, the files, and how long it has waited. */
const facts = (row: PendingReviewRow, now: number): string =>
  [row.agent, row.mode, TextKit.plural({ count: row.files, one: 'file' }), `waiting ${waited(row.createdAt, now)}`].join(' · ')

/**
 * One waiting review. The whole row is the button — a 44 px target on a phone — and Enter is handled here with its
 * default cancelled, so a keyboard opens one panel rather than the native click too.
 */
const rowView = PendingReviewsDef.fragment((h, model: PendingReviewsModel, row: PendingReviewRow) =>
  h.li
    .key(row.id)
    .class(styles.row)
    .attr('data-review', row.id)
    .children(
      Link.on(h.button.attr('type', 'button').attr('data-review-open', row.id).class(classes(phoneTargets, styles.open)), {
        as: 'button',
        activate: intent => PendingReviewsMessage.ClickedOpen({ threadId: row.threadId, intent }),
      }).children(
        h.span.class(styles.thread).children(row.threadId),
        h.span.attr('data-review-facts', row.id).class(styles.facts).children(facts(row, model.now)),
      ),
    ),
)

export const PendingReviewsNoDeps = PendingReviewsDef.make({
  init: $ => $.set({ rows: [], now: 0, loaded: false, error: '' }).run(LoadPendingReviews.make()),
  update: {
    Loaded: ($, { rows, now }) => $.evolve({ rows, now, loaded: true, error: '' }),
    ClickedOpen: ($, { threadId, intent }) =>
      $.emit(
        PendingReviewsEvents.OpenPanel(
          intent === 'newTab'
            ? { kind: reviewPanelKind, params: { threadId }, background: true }
            : intent === 'split'
              ? { kind: reviewPanelKind, params: { threadId }, beside: true }
              : { kind: reviewPanelKind, params: { threadId } },
        ),
      ),
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'pending-reviews-panel')
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        // The count is the badge: it says how much waits, and stays off while nothing does or before a read answers.
        PanelParts.header(h, {
          title: 'Pending reviews',
          count: model.loaded && model.error === '' && model.rows.length > 0 ? model.rows.length : undefined,
          subtitle: 'Accept, request changes and reject stay in the thread’s Review panel, where a person decides.',
        }),
        model.error === '' ? h.p.attr('id', 'pending-reviews-error') : PanelParts.error(h, { message: model.error, id: 'pending-reviews-error' }),
        model.rows.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims nothing waits.
            model.loaded && model.error === ''
            ? h.div.attr('data-review-empty', '').children(
                PanelParts.empty(h, {
                  icon: panelIcons.check,
                  title: 'No review is waiting for a decision.',
                  text: 'A run held for review lands here, and leaves once a person decides it.',
                }),
              )
            : []
          : h.ul
              .attr('id', 'pending-reviews-list')
              .class(panelClasses.list)
              .children(...model.rows.map(row => rowView(h, model, row))),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const PendingReviewsEvents = IslandEvents

/** Pending reviews on Effect UI: its one read goes through the page's connection. */
export const PendingReviews = PendingReviewsNoDeps.pipe(Component.provide(LoadPendingReviews.layer))

export default { component: PendingReviews, events: PendingReviewsEvents } satisfies IslandModule
