import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { PanelBadges } from '@maocode/runtime-contracts/ui'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { CountBadge } from '@maocode/web-plugin/count-badge'
import { type OpenableView, PagePanels } from '@maocode/web-plugin/page-panels'
import { Effect, Layer, Option, Schema } from 'effect'

/**
 * DSH's "Choose a view" (owner round 8, item 6): the views this page can open, each with its glyph, name and one line,
 * a search over them, and a pick that opens the view in this tab's place. Only views of the whole installation: a view
 * of one thread opens from that thread. A view whose plugin is off is left out.
 */

const View = Schema.Struct({
  kind: Schema.String,
  title: Schema.String,
  description: Schema.NullOr(Schema.String),
  icon: Schema.NullOr(Schema.String),
  /** How many things wait in it (its kind's badge); 0 draws no pill. */
  count: Schema.Int,
  tone: Schema.Literals(['accent', 'danger']),
})
type View = typeof View.Type

export const LauncherMessage = UiSchema.TaggedEnum({
  Loaded: { views: Schema.Array(View) },
  Typed: { query: Schema.String },
  Picked: { kind: Schema.String },
  /** Enter in the search opens the first view it matches. */
  Submitted: {},
})

/** The installation's plugins that are on, as `plugins.list` answers; only the fields the launcher reads. */
const Plugins = Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String }))

/** The views to offer: the page's list, less thread views and views of a plugin that is off, by name. */
export class LoadViews extends Command.Service<LoadViews>()('launcher/LoadViews', { args: {}, success: LauncherMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const panels = yield* PagePanels
      // A server that cannot say which plugins are on offers every view: each one says so itself when opened.
      const pluginsOff = client.invokeById('plugins.list', {}).pipe(
        Effect.map(answer =>
          Option.match(Schema.decodeUnknownOption(Plugins)(answer), {
            onNone: (): ReadonlyArray<string> => [],
            onSome: list => list.flatMap(each => (each.status === 'enabled' ? [] : [each.id])),
          }),
        ),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )
      // A view's count, as its rail item shows it: a failed read draws no pill.
      const countOf = (view: OpenableView) =>
        view.badge === undefined
          ? Effect.succeed(0)
          : client.invokeById(view.badge.operation, view.badge.input ?? {}).pipe(
              Effect.map(answer => PanelBadges.countOf(answer, view.badge?.field)),
              Effect.orElseSucceed(() => 0),
            )
      return () =>
        Effect.all([Effect.promise(() => panels.views()), pluginsOff], { concurrency: 'unbounded' }).pipe(
          Effect.flatMap(([listed, off]) =>
            Effect.forEach(
              listed.filter(view => !view.threadView && (view.plugin === undefined || !off.includes(view.plugin))),
              view =>
                Effect.map(countOf(view), count => ({
                  kind: view.kind,
                  title: view.title,
                  description: view.description ?? null,
                  icon: view.icon ?? null,
                  count,
                  tone: view.badge?.tone ?? 'accent',
                })),
              { concurrency: 'unbounded' },
            ),
          ),
          Effect.map(views => LauncherMessage.Loaded({ views: views.toSorted((left, right) => left.title.localeCompare(right.title)) })),
        )
    }),
  )
}

const styles = {
  page: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    height: '100%',
    overflowY: 'auto',
    paddingInline: 4,
    paddingBlock: 3,
    color: 'fg',
    phone: { paddingInline: 2, paddingBlock: 2 },
  }),
  title: css.class({ margin: 0, fontSize: 'xl', fontWeight: 'semibold' }),
  search: css.class({
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: '480px',
    height: '36px',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { height: '44px', maxWidth: 'none', fontSize: 'base' },
  }),
  grid: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
    gap: 0.5,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    phone: { gridTemplateColumns: '1fr' },
  }),
  entry: css.class({
    display: 'grid',
    gridTemplateColumns: '20px 1fr',
    columnGap: 1,
    alignItems: 'start',
    width: '100%',
    minHeight: '52px',
    paddingInline: 1,
    paddingBlock: 0.75,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    phone: { minHeight: '56px' },
  }),
  glyph: css.class({ display: 'inline-flex', width: '16px', height: '16px', marginTop: 0.25, color: 'fg-muted' }),
  // The name and its count pill on one line, the pill right after the name.
  head: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }),
  name: css.class({ fontSize: 'sm', fontWeight: 'medium' }),
  line: css.class({
    gridColumn: '2',
    color: 'fg-muted',
    fontSize: 'xs',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  }),
  empty: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
}

const Model = Schema.Struct({
  views: Schema.Array(View),
  query: Schema.String,
  loaded: Schema.Boolean,
  /** Enter came before the list: the first match opens once it arrives. */
  pending: Schema.Boolean,
})
type Model = typeof Model.Type

/** The views the search keeps: every word in the name or the line. */
const shown = (model: Model): ReadonlyArray<View> => {
  const words = model.query
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '')
  return model.views.filter(view => words.every(word => `${view.title} ${view.description ?? ''}`.toLowerCase().includes(word)))
}

const Def = Html.component({ name: 'Launcher', model: Model, message: LauncherMessage, events: IslandEvents })

/** A pick replaces this tab with the view: the launcher was only the way there. */
const opened = (kind: string) => IslandEvents.OpenPanel({ kind, params: {}, replace: true })

export const LauncherNoDeps = Def.make({
  init: $ => $.set({ views: [], query: '', loaded: false, pending: false }).run(LoadViews.make()),
  update: {
    Loaded: ($, { views }) => {
      const next = $.evolve({ views, loaded: true, pending: false })
      const first = $.model.pending ? shown(next.model)[0] : undefined
      return first === undefined ? next : next.emit(opened(first.kind))
    },
    Typed: ($, { query }) => $.evolve({ query }),
    Picked: ($, { kind }) => $.evolve({}).emit(opened(kind)),
    Submitted: $ => {
      if (!$.model.loaded) return $.evolve({ pending: true })
      const first = shown($.model)[0]
      return first === undefined ? $.evolve({}) : $.evolve({}).emit(opened(first.kind))
    },
  },
  view: (h, model) => {
    const views = shown(model)
    return h.section
      .attr('data-launcher', '')
      .attr('aria-busy', String(!model.loaded))
      .class(styles.page)
      .children(
        h.h1.class(styles.title).children('Choose a view'),
        h.div.children(
          h.input
            .attr('type', 'text')
            .attr('role', 'searchbox')
            .attr('data-launcher-search', '')
            .attr('aria-label', 'Search views')
            .attr('placeholder', 'Search views')
            .attr('autofocus', '')
            .class(styles.search)
            .value(model.query)
            .on('input', ({ value }) => LauncherMessage.Typed({ query: value }))
            .on('keydown', ({ key }) => (key === 'Enter' ? LauncherMessage.Submitted() : undefined), { preventDefault: true }),
        ),
        views.length === 0
          ? h.p
              .attr('data-launcher-empty', '')
              .class(styles.empty)
              .children(model.loaded ? 'No view matches the search' : 'Reading the views…')
          : h.ul
              .attr('aria-label', 'Views')
              .attr('data-launcher-views', String(views.length))
              .class(styles.grid)
              .children(
                ...views.map(view =>
                  h.li.key(view.kind).children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-launcher-view', view.kind)
                      .class(styles.entry)
                      .on('click', () => LauncherMessage.Picked({ kind: view.kind }))
                      .children(
                        h.span
                          .class(styles.glyph)
                          .attr('aria-hidden', 'true')
                          .children(view.icon === null ? null : h.span.class(view.icon)),
                        h.span
                          .class(styles.head)
                          .children(
                            h.span.class(styles.name).children(view.title),
                            view.count <= 0
                              ? null
                              : h.span
                                  .class(CountBadge.pill)
                                  .attr('data-launcher-count', view.kind)
                                  .attr('data-tone', view.tone)
                                  .attr('aria-label', `${view.count} waiting`)
                                  .children(CountBadge.text(view.count)),
                          ),
                        view.description === null ? null : h.span.class(styles.line).children(view.description),
                      ),
                  ),
                ),
              ),
      )
  },
})

/** The launcher on Effect UI: its read takes this instance's page list and connection (`local`). */
export const Launcher = LauncherNoDeps.pipe(Component.provide([LoadViews.layer.pipe(Layer.provide(PagePanels.layer))], { local: true }))

export default { component: Launcher, events: IslandEvents } satisfies IslandModule
