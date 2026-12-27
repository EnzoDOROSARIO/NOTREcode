import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { Changelog } from '@notrecode/runtime-contracts/changelog'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { phoneTargets, srOnly } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { SeenView } from '@notrecode/web-plugin/reach-edge'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
import { IncomingRevision, InstalledChange, installationUpdates, pluginsWhatsNew, pluginsWhatsNewAck } from '../contracts.ts'
import { NewsDays, type NewsSection } from './news-days.ts'

/**
 * The What's new panel: what changed in the running build and in the plugins here (`plugins.whatsNew`), as one flat list
 * under a heading per day or per week. Each heading says where its changes went, counted from the changes themselves.
 *
 * A dot marks what this person has not seen. It clears once the line was on screen long enough to read, and
 * `plugins.whatsNewAck` keeps that in the installation's home, so the CLI and an agent see the same position.
 */

const Span = Schema.Literals(['day', 'week'])

/** The panel's shareable view state: a list by day or by week (`p.whats-new.by`). */
export const whatsNewUrl = PanelUrl.make({
  plugin: 'whats-new',
  fields: { by: Span },
  defaults: { by: 'day' },
})

export const WhatsNewMessage = UiSchema.TaggedEnum({
  Reported: { changes: Schema.Array(InstalledChange), build: Schema.NullOr(Schema.String), historyHint: Schema.String, now: Schema.Number },
  ReadUrl: { by: Span },
  PickedSpan: { by: Span },
  ClickedMore: { key: Schema.String },
  Saw: { id: Schema.String },
  /** Nothing new was seen for a moment: what was seen since the last write goes out as one. */
  PausedReading: {},
  ClickedMarkAll: {},
  MarkedAll: {},
  SavedSeen: {},
  Failed: { message: Schema.String },
  UpdateReported: { behind: Schema.Int, incoming: Schema.Array(IncomingRevision) },
  ClickedUpdate: {},
})

/** `plugins.whatsNew` with the last two weeks: what was read stays in the list, without its dot. */
export class LoadChanges extends Command.Service<LoadChanges>()('whats-new-island/LoadChanges', {
  args: {},
  success: WhatsNewMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(pluginsWhatsNew, { seen: true }).pipe(
          Effect.match({
            onSuccess: ({ changes, build, historyHint }) => WhatsNewMessage.Reported({ changes, build, historyHint, now: WallClock.currentTimeMillis() }),
            onFailure: error => WhatsNewMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/**
 * `installation.updates`: the revisions the Update chip counts, read without fetching. A read that fails shows nothing
 * here: the chip and the Update panel own that error.
 */
export class LoadUpdate extends Command.Service<LoadUpdate>()('whats-new-island/LoadUpdate', {
  args: {},
  success: WhatsNewMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(installationUpdates, {}, { maxAge: 5_000 }).pipe(
          Effect.match({
            onSuccess: status => WhatsNewMessage.UpdateReported({ behind: status.behind, incoming: status.incoming }),
            onFailure: () => WhatsNewMessage.UpdateReported({ behind: 0, incoming: [] }),
          }),
        )
    }),
  )
}

/** Waits for a pause between two lines seen, so a screen of them is one write. */
export class AwaitPause extends Command.Service<AwaitPause>()('whats-new-island/AwaitPause', {
  args: {},
  success: WhatsNewMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.as(Effect.sleep('300 millis'), WhatsNewMessage.PausedReading())))
}

/** `plugins.whatsNewAck` for the lines a person saw. */
export class SaveSeen extends Command.Service<SaveSeen>()('whats-new-island/SaveSeen', {
  args: { seen: Schema.Array(Schema.String) },
  success: WhatsNewMessage,
  mode: 'queue',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ seen }: { readonly seen: ReadonlyArray<string> }) =>
        client.invoke(pluginsWhatsNewAck, { seen: [...seen] }).pipe(
          Effect.match({
            onSuccess: () => WhatsNewMessage.SavedSeen(),
            onFailure: error => WhatsNewMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `plugins.whatsNewAck` for everything up to the build the list shows. */
export class MarkAll extends Command.Service<MarkAll>()('whats-new-island/MarkAll', {
  args: { build: Schema.NullOr(Schema.String) },
  success: WhatsNewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ build }: { readonly build: string | null }) =>
        client.invoke(pluginsWhatsNewAck, { through: 'all', ...(build === null ? {} : { build }) }).pipe(
          Effect.match({
            onSuccess: () => WhatsNewMessage.MarkedAll(),
            onFailure: error => WhatsNewMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  sections: css.class({ display: 'flex', flexDirection: 'column', gap: 3 }),
  head: css.class({ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.25, minWidth: 0, paddingBottom: 0.75 }),
  title: css.class({ margin: 0, fontSize: 'heading', fontWeight: 'semibold', color: 'fg', whiteSpace: 'nowrap' }),
  summary: css.class({ margin: 0, minWidth: 0, color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums', paneNarrow: { flexBasis: '100%' } }),
  update: css.class({ marginInlineStart: 'auto', alignSelf: 'center' }),
  group: css.class({
    display: 'grid',
    gridTemplateColumns: '136px minmax(0, 68ch)',
    columnGap: 2,
    paddingBlock: 0.5,
    paneCompact: { display: 'block', paddingTop: 1, paddingBottom: 0.25 },
  }),
  area: css.class({
    margin: 0,
    paddingTop: 0.5,
    color: 'fg-muted',
    fontSize: 'sm',
    fontWeight: 'normal',
    overflowWrap: 'anywhere',
    // Nearer its own lines than the ones above.
    paneCompact: { paddingTop: 0.5, $raw: { marginBottom: '-3px' } },
  }),
  lines: css.class({ margin: 0, padding: 0, listStyle: 'none' }),
  line: css.class({ position: 'relative', maxWidth: '68ch', paddingBlock: 0.5, fontSize: 'base', lineHeight: 'normal' }),
  text: css.class({ color: 'fg', overflowWrap: 'anywhere' }),
  dot: css.class({
    position: 'absolute',
    insetInlineStart: '-13px',
    // The middle of the first line.
    top: '10px',
    width: '6px',
    height: '6px',
    borderRadius: 'round',
    backgroundColor: 'accent',
    transitionProperty: 'opacity',
    transitionDuration: 'slow',
    '&[data-seen="true"]': { opacity: 0 },
  }),
  moreDot: css.class({
    position: 'absolute',
    insetInlineStart: '-2px',
    top: 'calc(50% - 3px)',
    width: '6px',
    height: '6px',
    borderRadius: 'round',
    backgroundColor: 'accent',
  }),
  // On the sentences' edge: the button's own padding hangs in the margin, where the dot of its hidden lines goes too.
  moreLine: css.class({ position: 'relative', marginInlineStart: '141px', color: 'fg-muted', paneCompact: { marginInlineStart: '-11px' } }),
  end: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'sm' }),
}

const WhatsNewModel = Schema.Struct({
  changes: Schema.Array(InstalledChange),
  build: Schema.NullOr(Schema.String),
  historyHint: Schema.String,
  now: Schema.Number,
  by: Span,
  /** The headings whose whole list is open. */
  open: Schema.Array(Schema.String),
  /** The lines seen here, and those of them no write carries yet. */
  seen: Schema.Array(Schema.String),
  unsaved: Schema.Array(Schema.String),
  error: Schema.String,
  received: Schema.Boolean,
  busy: Schema.Boolean,
  /** Revisions the checkout is behind its remote branch, as last fetched (what the Update chip counts). */
  behind: Schema.Int,
  incoming: Schema.Array(IncomingRevision),
})

type WhatsNewModel = typeof WhatsNewModel.Type

const WhatsNewDef = Html.component({ name: 'WhatsNew', model: WhatsNewModel, message: WhatsNewMessage, events: IslandEvents })

/** How many lines a heading shows before "Show more". */
const shown = { day: 12, week: 20 } as const

/** How many areas a summary names: one line on a phone too. */
const summaryAreas = 4

const isUnread = (model: WhatsNewModel, change: InstalledChange) => change.unread && !model.seen.includes(change.id)

/** One change: its sentence, and a dot in the margin while it is unread. */
const changeView = WhatsNewDef.fragment((h, model: WhatsNewModel, change: InstalledChange) => {
  const unread = isUnread(model, change)
  const line = h.li
    .key(change.id)
    .attr('data-change', change.id)
    .attr('data-unread', unread ? '' : undefined)
    .class(styles.line)
  return (change.unread ? line.onMount(SeenView({ id: change.id }).pipe(Mount.map(id => WhatsNewMessage.Saw({ id })))) : line).children(
    change.unread && h.span.attr('aria-hidden', 'true').attr('data-seen', String(!unread)).class(styles.dot),
    h.span.class(styles.text).children(...PanelParts.inlineCode(h, change.text), unread && h.span.class(srOnly).children(' Unread')),
  )
})

/** The areas under one heading, the busiest first and each named once, with their changes beside the name. */
const areasView = WhatsNewDef.fragment((h, model: WhatsNewModel, section: Pick<NewsSection, 'key' | 'changes'>) => {
  const limit = shown[model.by]
  const sorted = NewsDays.areas(section.changes).flatMap(each => each.changes)
  // One or two lines behind a button cost as much room as the button.
  const whole = sorted.length <= limit + 2 || model.open.includes(section.key)
  const folded = whole ? [] : sorted.slice(limit)
  const unread = folded.some(change => isUnread(model, change))
  return [
    h.div.children(
      ...NewsDays.areas(whole ? sorted : sorted.slice(0, limit)).map(({ area, changes }) =>
        h.div
          .key(area)
          .class(styles.group)
          .children(
            h.h3.attr('data-news-area', '').class(styles.area).children(area),
            h.ul.class(styles.lines).children(...changes.map(change => changeView(h, model, change))),
          ),
      ),
    ),
    folded.length > 0 &&
      h.div.class(styles.moreLine).children(
        unread && h.span.attr('aria-hidden', 'true').class(styles.moreDot),
        h.button
          .attr('type', 'button')
          .attr('data-more', section.key)
          .class(buttonClasses.ghostSm, phoneTargets)
          .on('click', WhatsNewMessage.ClickedMore({ key: section.key }))
          .children(
            `Show ${folded.length} more`,
            unread && h.span.class(srOnly).children(', some unread'),
            h.span.attr('aria-hidden', 'true').class(iconMasks.chevronDown),
          ),
      ),
  ]
})

const sectionView = WhatsNewDef.fragment((h, model: WhatsNewModel, section: NewsSection) =>
  h.section
    .key(section.key)
    .attr('data-news-section', section.key)
    .attr('aria-label', section.title)
    .children(
      h.div.class(styles.head).children(
        h.h2.class(styles.title).children(section.title),
        // One change says its own area.
        section.changes.length > 1 &&
          h.p.attr('data-news-summary', '').class(styles.summary).children(NewsDays.summary(section.changes, summaryAreas)),
      ),
      ...areasView(h, model, section),
    ),
)

/**
 * What a revision tells a person: its `Changelog:` line, or its subject when it wrote none (as `workstream.changelog`
 * does); `Changelog: none` decided there is nothing to tell.
 */
const changeOf = (revision: IncomingRevision): string | undefined =>
  revision.changelog === undefined
    ? revision.subject.replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/u, '')
    : revision.changelog.toLowerCase() === 'none'
      ? undefined
      : revision.changelog

/** The update waiting: what it brings, in the same lines, and the press that opens the Update panel to take it. */
const updateView = WhatsNewDef.fragment((h, model: WhatsNewModel) => {
  const changes = model.incoming.flatMap((revision): ReadonlyArray<InstalledChange> => {
    const text = changeOf(revision)
    return text === undefined
      ? []
      : [{ id: revision.short, text: Changelog.sentence(text), area: Changelog.area(revision.subject) ?? 'Other', at: revision.at, unread: false }]
  })
  return h.section
    .attr('id', 'whats-new-update')
    .attr('aria-label', 'Next update')
    .children(
      h.div.class(styles.head).children(
        h.h2.class(styles.title).children('Next update'),
        h.p.class(styles.summary).children(changes.length === 0 ? 'Nothing you will notice' : NewsDays.summary(changes, summaryAreas)),
        Button(h, { props: { type: 'button' }, onPress: WhatsNewMessage.ClickedUpdate() })
          .attr('data-action', 'open-update')
          .class(buttonClasses.secondarySm, styles.update, phoneTargets)
          .children('Update'),
      ),
      ...(changes.length === 0 ? [] : areasView(h, model, { key: 'update', changes })),
    )
})

const actionsView = WhatsNewDef.fragment((h, model: WhatsNewModel) => {
  const unread = model.changes.some(change => isUnread(model, change))
  return [
    PanelParts.segmented(h, {
      label: 'Group by',
      value: model.by,
      options: [
        { value: 'day', label: 'Day' },
        { value: 'week', label: 'Week' },
      ],
      onPick: by => WhatsNewMessage.PickedSpan({ by }),
    }),
    Button(h, { props: { type: 'button', disabled: model.busy || !unread }, onPress: WhatsNewMessage.ClickedMarkAll() })
      .attr('data-action', 'mark-all')
      .attr('aria-label', 'Mark all read')
      .attr('data-tip', unread ? 'Mark all read' : 'All read')
      .class(buttonClasses.iconSm, phoneTargets)
      .children(h.span.attr('aria-hidden', 'true').class(iconMasks.checkCheck)),
  ]
})

export const WhatsNewNoDeps = WhatsNewDef.make({
  init: $ =>
    $.set({
      received: false,
      changes: [],
      build: null,
      historyHint: '',
      now: 0,
      ...whatsNewUrl.defaults,
      open: [],
      seen: [],
      unsaved: [],
      error: '',
      busy: false,
      behind: 0,
      incoming: [],
    }).run(
      whatsNewUrl.load(values => WhatsNewMessage.ReadUrl(values)),
      LoadChanges.make(),
      LoadUpdate.make(),
    ),
  update: {
    Reported: ($, report) => $.evolve({ ...report, received: true, seen: [], error: '' }),
    ReadUrl: ($, { by }) => $.evolve({ by }),
    PickedSpan: ($, { by }) => $.evolve({ by, open: [] }).run(whatsNewUrl.save({ by })),
    ClickedMore: ($, { key }) => $.evolve({ open: [...$.model.open, key] }),
    Saw: ($, { id }) => ($.model.seen.includes(id) ? $ : $.evolve({ seen: [...$.model.seen, id], unsaved: [...$.model.unsaved, id] }).run(AwaitPause.make())),
    PausedReading: $ => ($.model.unsaved.length === 0 ? $ : $.evolve({ unsaved: [] }).run(SaveSeen.make({ seen: $.model.unsaved }))),
    ClickedMarkAll: $ => $.evolve({ busy: true, error: '' }).run(MarkAll.make({ build: $.model.build })),
    MarkedAll: $ => $.evolve({ busy: false, unsaved: [], changes: $.model.changes.map(change => ({ ...change, unread: false })) }),
    SavedSeen: $ => $,
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    UpdateReported: ($, { behind, incoming }) => $.evolve({ behind, incoming }),
    ClickedUpdate: $ => $.emit(IslandEvents.OpenPanel({ kind: 'notrecode-update', params: {} })),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'whats-new-panel')
      .attr('data-panel-page', '')
      .attr('aria-busy', String(model.busy))
      .class(panelClasses.pageLaneMarked)
      .children(
        PanelParts.header(h, { title: 'What’s new', oneRow: true, actions: model.changes.length === 0 ? [] : actionsView(h, model) }),
        model.error === '' ? [] : PanelParts.error(h, { message: model.error, id: 'whats-new-error' }),
        !model.received && model.error === '' ? PanelParts.loading(h, { label: "Reading what's new", marker: 'data-whats-new-loading' }) : [],
        h.div
          .class(styles.sections)
          .children(
            model.behind === 0 ? [] : updateView(h, model),
            ...NewsDays.sections({ changes: model.changes, by: model.by, now: model.now }).map(section => sectionView(h, model, section)),
          ),
        // A failed read knows nothing, and a missing history says so itself: neither is "nothing new".
        model.received && model.changes.length === 0 && model.error === '' && model.behind === 0 && model.historyHint === ''
          ? h.div
              .attr('id', 'whats-new-empty')
              .children(PanelParts.empty(h, { icon: panelIcons.check, title: 'Nothing new yet', text: 'After an update, what changed shows here.' }))
          : [],
        model.historyHint !== ''
          ? h.p.class(styles.end).attr('data-history-hint', '').children(model.historyHint)
          : model.changes.length > 0 && h.p.class(styles.end).children('The last two weeks.'),
      ),
  subscriptions: () => [Subscription.make('whatsNewUrl', whatsNewUrl.changes.pipe(Stream.map(values => WhatsNewMessage.ReadUrl(values))))],
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const WhatsNewEvents = IslandEvents

/** What's new on Effect UI: its Commands read and acknowledge through the page's connection. */
export const WhatsNew = WhatsNewNoDeps.pipe(Component.provide([LoadChanges.layer, LoadUpdate.layer, AwaitPause.layer, SaveSeen.layer, MarkAll.layer]))

export default { component: WhatsNew, events: WhatsNewEvents } satisfies IslandModule
