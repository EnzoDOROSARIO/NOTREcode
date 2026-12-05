import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes } from '@maocode/web-plugin/design'
import { Effect, Queue, Schema, Stream } from 'effect'
import { PageSlots, Rect, Target } from './page-slots.ts'

/**
 * Inspect ("Why is this here?"), shaped like the browser devtools' picker (docs/research/inspect-ux-2026-12-05.md):
 * while inspect mode is on, the slot item under the pointer gets an outline and a small infobar (`plugin · slot`, as
 * Chrome's and Firefox's highlighter label the element); a click (or Alt+click with the mode off) pins it in the
 * Inspect panel (`./inspect-panel.ts`), a tab of the right dock that pushes the page aside like docked DevTools.
 * Escape ends the mode.
 */

const Hover = Schema.Struct({ regionId: Schema.String, itemId: Schema.String, rect: Rect })

const Model = Schema.Struct({
  outlines: Schema.Boolean,
  /** What the page-wide listener picks on right now: any click (`mode`), Alt+click (`alt`), or not listening yet. */
  picking: Schema.Literals(['none', 'alt', 'mode']),
  owners: Schema.Record(Schema.String, Schema.String),
  hover: Schema.NullOr(Hover),
})

export const InspectMessage = UiSchema.TaggedEnum({
  ModeRead: { outlines: Schema.Boolean },
  Listening: { picking: Schema.Literals(['alt', 'mode']) },
  OwnersRead: { owners: Schema.Record(Schema.String, Schema.String) },
  Hovered: { hover: Schema.NullOr(Hover) },
  Picked: { target: Target },
  Escaped: {},
})
type InspectMessage = typeof InspectMessage.Type

/** Which plugin owns each slot item id, for the hover label; read once when the mode turns on. */
export class LoadOwners extends Command.Service<LoadOwners>()('inspect/Owners', { args: {}, success: InspectMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        PageSlots.readOwners.pipe(
          Effect.map(owners => InspectMessage.OwnersRead({ owners })),
          Effect.provideService(KernelClient, client),
        )
    }),
  )
}

const mode = PageSlots.modeChanges.pipe(Stream.map(outlines => InspectMessage.ModeRead({ outlines })))

/**
 * The page-wide picker. Alt+click always pins; with the mode on, a plain click or tap pins too and the pointer's item
 * is reported for the hover outline. The press under a pick is swallowed, so the control under it never opens a menu.
 * Escape anywhere ends the mode.
 */
const picks = (outlines: boolean) =>
  Stream.callback<InspectMessage>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        let hovered: Element | undefined
        const picking = (event: MouseEvent) => (outlines || event.altKey) && PageSlots.wrapperAt(event.target) !== undefined
        const onClick = (event: MouseEvent) => {
          if (!picking(event)) return
          const wrapper = PageSlots.wrapperAt(event.target)
          const target = wrapper === undefined ? null : PageSlots.targetOf(wrapper)
          if (target === null) return
          event.preventDefault()
          event.stopPropagation()
          Queue.offerUnsafe(queue, InspectMessage.Picked({ target }))
        }
        const onPress = (event: MouseEvent) => {
          if (!picking(event)) return
          event.preventDefault()
          event.stopPropagation()
        }
        const onMove = (event: PointerEvent) => {
          if (!outlines || event.pointerType === 'touch') return
          const wrapper = PageSlots.wrapperAt(event.target)
          if (wrapper === hovered) return
          hovered = wrapper
          const regionId = wrapper === undefined ? null : PageSlots.regionOf(wrapper)
          const itemId = wrapper?.getAttribute('data-ui-item') ?? null
          const rect = wrapper === undefined ? null : PageSlots.boxOf(wrapper)
          Queue.offerUnsafe(queue, InspectMessage.Hovered({ hover: regionId === null || itemId === null || rect === null ? null : { regionId, itemId, rect } }))
        }
        const onKey = (event: KeyboardEvent) => {
          if (event.key === 'Escape') Queue.offerUnsafe(queue, InspectMessage.Escaped())
        }
        document.addEventListener('click', onClick, true)
        document.addEventListener('pointerdown', onPress, true)
        document.addEventListener('mousedown', onPress, true)
        document.addEventListener('pointermove', onMove, true)
        document.addEventListener('keydown', onKey)
        Queue.offerUnsafe(queue, InspectMessage.Listening({ picking: outlines ? 'mode' : 'alt' }))
        return () => {
          document.removeEventListener('click', onClick, true)
          document.removeEventListener('pointerdown', onPress, true)
          document.removeEventListener('mousedown', onPress, true)
          document.removeEventListener('pointermove', onMove, true)
          document.removeEventListener('keydown', onKey)
        }
      }),
      remove => Effect.sync(remove),
    ).pipe(Effect.andThen(Effect.never)),
  )

const styles = {
  infobar: css.class({
    position: 'fixed',
    zIndex: 59,
    pointerEvents: 'none',
    display: 'flex',
    gap: 0.5,
    alignItems: 'baseline',
    maxWidth: 'min(420px, calc(100vw - 16px))',
    paddingInline: 1,
    paddingBlock: 0.5,
    borderRadius: 'sm',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg',
    fontSize: 'xs',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    left: 'var(--inspect-label-left)',
    top: 'var(--inspect-label-top)',
  }),
  mono: css.class({ fontFamily: 'mono' }),
  mark: css.class({ color: 'accent-ink', fontWeight: 'semibold' }),
}

/** The infobar above the box, or below it when it would leave the top (Firefox's flip). */
const labelStyle = (rect: Rect) => ({
  '--inspect-label-left': `max(8px, min(${Math.round(rect.left)}px, calc(100vw - 428px)))`,
  '--inspect-label-top': rect.top >= 28 ? `${Math.round(rect.top - 26)}px` : `${Math.round(rect.top + rect.height + 4)}px`,
})

const Def = Html.component({ name: 'Inspector', model: Model, message: InspectMessage, events: IslandEvents })

const modeCommand = (on: boolean) => IslandEvents.RunCommand({ command: 'inspect.mode', input: { on } })

export const InspectorNoDeps = Def.make({
  init: $ => $.set({ outlines: false, picking: 'none', owners: {}, hover: null }),
  subscriptions: ({ model }) => [Subscription.make('mode', mode), Subscription.make('picks', model.outlines, picks)],
  update: {
    Listening: ($, { picking }) => $.evolve({ picking }),
    ModeRead: ($, { outlines }) => {
      const next = $.evolve({ outlines, hover: outlines ? $.model.hover : null })
      return outlines && !$.model.outlines ? next.run(LoadOwners.make()) : next
    },
    OwnersRead: ($, { owners }) => $.evolve({ owners }),
    Hovered: ($, { hover }) => $.evolve({ hover }),
    // The panel is one tab of the right dock: picking again retargets it (and mounts it again on the new item).
    Picked: ($, { target }) =>
      $.evolve({ hover: null }).emit(IslandEvents.RunCommand({ command: 'panel.open', input: { kind: 'inspect', params: { ...target } } })),
    // Escape ends the mode (Chrome's picker, VS Code's Inspect Context Keys); the tab closes like any tab.
    Escaped: $ => ($.model.outlines ? $.evolve({ hover: null }).emit(modeCommand(false)) : $),
  },
  view: (h, model) =>
    h.div
      .attr('data-inspect', model.outlines ? 'on' : 'off')
      .attr('data-inspect-picking', model.picking)
      .children(
        model.hover === null
          ? null
          : [
              h.div
                .class(classes(PageSlots.boxStyles.box, PageSlots.boxStyles.hoverBox))
                .attr('data-part', 'inspect-hover')
                .style(PageSlots.boxStyle(model.hover.rect)),
              h.div
                .class(styles.infobar)
                .attr('data-part', 'inspect-infobar')
                .style(labelStyle(model.hover.rect))
                .children(
                  h.span.class(styles.mark).children(PageSlots.ownerOf(model.owners, model.hover.itemId)),
                  h.span.class(styles.mono).children(`· ${model.hover.regionId}`),
                ),
            ],
      ),
})

export const Inspector = InspectorNoDeps.pipe(Component.provide([LoadOwners.layer]))

export default { component: Inspector, events: IslandEvents } satisfies IslandModule
