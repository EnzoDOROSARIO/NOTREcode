import { Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema, Stream } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { Attachments, type Pending } from './attachments.ts'
import { ComposerFacts, composerChannels } from './composer-facts.ts'

/**
 * The composer's files as DSH draws them: square tiles in one row that scrolls sideways, an image opening the gallery,
 * each with its ×. The core item (`core:files`) of the composer card's attachment row (`thread.composer.attachments`),
 * so a plugin's own attachment (the annotations' chip) sits beside the images in the same row. It reads the files the
 * thread view keeps (`composer-facts.ts`) and asks it to open or drop one.
 */

const TrayProps = Schema.Struct({
  /** The layout's panel id: the channel the thread view publishes this tab's facts on. */
  panel: Schema.String,
})

export const ComposerTrayMessage = UiSchema.TaggedEnum({
  Received: { facts: ComposerFacts },
  RemovedFile: { index: Schema.Number },
  OpenedPending: { index: Schema.Number },
})

export const ComposerTrayEvents = UiSchema.TaggedEnum({
  RemovedFile: { index: Schema.Number },
  /** A pending image's tile: the gallery opens on it (`pending:<index>`). */
  OpenedPending: { index: Schema.Number },
})

/**
 * DSH's strip of attachments scrolls sideways: its ‹ and › move it by most of its width, and each shows only while
 * there is more that way. The strip's own scroll state, so the Model never holds a pixel offset.
 */
export const TrayScroll = Mount.makeStream('ComposerTrayScroll', { args: {} }, (element: Element) =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const strip = element.querySelector('[data-part="tray-strip"]')
        const back = element.querySelector('[data-part="tray-back"]')
        const next = element.querySelector('[data-part="tray-next"]')
        if (!(strip instanceof HTMLElement) || !(back instanceof HTMLElement) || !(next instanceof HTMLElement)) return () => undefined
        const mark = () => {
          back.hidden = strip.scrollLeft <= 1
          next.hidden = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1
        }
        const step = (direction: number) => () => strip.scrollBy({ left: direction * strip.clientWidth * 0.8, behavior: 'smooth' })
        const toBack = step(-1)
        const toNext = step(1)
        const observer = new ResizeObserver(mark)
        observer.observe(strip)
        strip.addEventListener('scroll', mark, { passive: true })
        back.addEventListener('click', toBack)
        next.addEventListener('click', toNext)
        mark()
        return () => {
          observer.disconnect()
          strip.removeEventListener('scroll', mark)
          back.removeEventListener('click', toBack)
          next.removeEventListener('click', toNext)
        }
      }),
      remove => Effect.sync(remove),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)

const styles = {
  // One item of the attachment row: it takes the row's room left beside a plugin's chip.
  tray: css.class({ position: 'relative', flex: '1 1 0px', minWidth: 0, paddingTop: 1.5 }),
  strip: css.class({
    display: 'flex',
    gap: 1,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    overflowX: 'auto',
    scrollSnapType: 'x proximity',
    scrollbarWidth: 'none',
    '&::-webkit-scrollbar': { display: 'none' },
  }),
  // A tile and, under an image, its caption: "Image 2" is what a message calls it (DSH's @Image 2, owner round 33).
  item: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.25, flex: 'none', scrollSnapAlign: 'start' }),
  caption: css.class({ color: 'fg-muted', fontSize: '2xs' }),
  badge: css.class({
    position: 'absolute',
    top: '3px',
    left: '3px',
    paddingInline: 0.5,
    borderRadius: 'sm',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    fontSize: '2xs',
    opacity: 0,
  }),
  tile: css.class({
    position: 'relative',
    flex: 'none',
    width: '64px',
    height: '64px',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
    _hover: { '& > [data-part="tray-remove"], & [data-part="image-badge"]': { opacity: 1 } },
    '&:focus-within [data-part="image-badge"]': { opacity: 1 },
    phone: { width: '72px', height: '72px' },
  }),
  open: css.class({ display: 'block', width: '100%', height: '100%', padding: 0, border: 0, backgroundColor: 'transparent', cursor: 'zoom-in' }),
  image: css.class({ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }),
  fileTile: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 0.25,
    width: '100%',
    height: '100%',
    paddingInline: 0.5,
    color: 'fg-muted',
    fontSize: '2xs',
  }),
  fileName: css.class({ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg' }),
  remove: css.class({
    position: 'absolute',
    top: '3px',
    right: '3px',
    display: 'grid',
    placeItems: 'center',
    width: '20px',
    height: '20px',
    padding: 0,
    border: 0,
    borderRadius: 'full',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    opacity: 0,
    transitionProperty: 'opacity',
    transitionDuration: 'fast',
    '&:focus-visible': { opacity: 1 },
    touch: { opacity: 1, width: '28px', height: '28px' },
    phone: { opacity: 1 },
  }),
  arrow: css.class({
    position: 'absolute',
    // On the tile's middle, above the caption: the tray's top padding and half a tile.
    top: '44px',
    phone: { top: '48px' },
    transform: 'translateY(-50%)',
    display: 'grid',
    placeItems: 'center',
    width: '32px',
    height: '32px',
    padding: 0,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'full',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'control',
    cursor: 'pointer',
    '&[hidden]': { display: 'none' },
  }),
  arrowBack: css.class({ left: '4px' }),
  arrowNext: css.class({ right: '4px' }),
  flip: css.class({ transform: 'rotate(180deg)' }),
}

const TrayModel = Schema.Struct({ facts: ComposerFacts })

const TrayDef = Html.component({ name: 'ComposerTray', props: TrayProps, model: TrayModel, message: ComposerTrayMessage, events: ComposerTrayEvents })

export const ComposerTray = TrayDef.make({
  init: $ => $.set({ facts: composerChannels.of($.props.panel).current() }),
  subscriptions: $ => [
    Subscription.make('facts', composerChannels.of($.props.panel).changes.pipe(Stream.map(facts => ComposerTrayMessage.Received({ facts })))),
  ],
  update: {
    Received: ($, { facts }) => $.evolve({ facts }),
    RemovedFile: ($, { index }) => $.emit(ComposerTrayEvents.RemovedFile({ index })),
    OpenedPending: ($, { index }) => $.emit(ComposerTrayEvents.OpenedPending({ index })),
  },
  view: (h, model) => {
    const facts = model.facts
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    // The model reads the images in this order, so "Image 2" is the second image, whatever files sit between them.
    const tile = (file: Pending, index: number) => {
      // The model reads the images in this order, so "Image 2" is the second image, whatever files sit between them.
      const number = Attachments.isImage(file.mediaType) ? facts.pending.slice(0, index + 1).filter(each => Attachments.isImage(each.mediaType)).length : 0
      const box = h.div
        .class(styles.tile)
        .attr('data-tip', `${file.name} · ${Attachments.sizeLabel(file.size)}`)
        .children(
          number > 0
            ? h.button
                .attr('type', 'button')
                .class(styles.open)
                .attr('aria-label', `Open Image ${number}, ${file.name}`)
                .on('click', ComposerTrayMessage.OpenedPending({ index }))
                .children(
                  h.img.class(styles.image).attr('src', file.dataUrl).attr('alt', ''),
                  h.span.class(styles.badge).attr('data-part', 'image-badge').children(`#${number}`),
                )
            : h.span
                .class(styles.fileTile)
                .children(
                  h.span.class(iconMasks.attach).attr('aria-hidden', 'true'),
                  h.span.class(styles.fileName).attr('data-part', 'file-name').children(file.name),
                  h.span.children(Attachments.sizeLabel(file.size)),
                ),
          h.button
            .attr('type', 'button')
            .class(styles.remove)
            .attr('data-part', 'tray-remove')
            .attr('aria-label', `Remove ${file.name}`)
            .on('click', ComposerTrayMessage.RemovedFile({ index }))
            .children('×'),
        )
      return h.li
        .key(`${index}:${file.name}`)
        .class(styles.item)
        .attr('data-part', 'pending-file')
        .attr('data-image-number', number > 0 ? String(number) : undefined)
        .children(
          box,
          number > 0 ? h.span.class(styles.caption).attr('data-part', 'image-caption').attr('aria-hidden', 'true').children(`Image ${number}`) : null,
        )
    }
    if (facts.pending.length === 0) return h.div.attr('id', id('attachment-tray')).attr('hidden', '')
    return h.div
      .attr('id', id('attachment-tray'))
      .class(styles.tray)
      .onMount(TrayScroll({}).pipe(Mount.map(() => Component.noop)))
      .children(
        h.ul
          .class(styles.strip)
          .attr('data-part', 'tray-strip')
          .attr('aria-label', 'Attachments')
          .children(...facts.pending.map(tile)),
        h.button
          .attr('type', 'button')
          .class(classes(styles.arrow, styles.arrowBack))
          .attr('data-part', 'tray-back')
          .attr('aria-label', 'Earlier attachments')
          .attr('hidden', '')
          .children(h.span.class(classes(iconMasks.chevron, styles.flip)).attr('aria-hidden', 'true')),
        h.button
          .attr('type', 'button')
          .class(classes(styles.arrow, styles.arrowNext))
          .attr('data-part', 'tray-next')
          .attr('aria-label', 'Later attachments')
          .attr('hidden', '')
          .children(h.span.class(iconMasks.chevron).attr('aria-hidden', 'true')),
      )
  },
})
