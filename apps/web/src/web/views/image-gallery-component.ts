import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { type AlertDialogParts, Dialog } from '@effect/ui-kit'
import { Schema } from 'effect'
import { classes, phoneTargets, srOnly } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '../icons.ts'

/**
 * DSH's image gallery: a thread's images at full size, one at a time, opened from a thumbnail in a sent message. ← and
 * → (or the side buttons) walk every image the thread holds, in the order they were sent; a press outside, Escape or
 * Close shuts it. A plain dialog, loaded with the first opened image. The thread view owns which image is open
 * (`page.thread.image.*`), so this draws and reports.
 */

const Image = Schema.Struct({ uri: Schema.String, name: Schema.String, src: Schema.String })

const GalleryProps = Schema.Struct({ images: Schema.Array(Image), index: Schema.Number })

const GalleryMessage = UiSchema.TaggedEnum({ Closed: {}, Stepped: { delta: Schema.Number } })

const GalleryEvents = UiSchema.TaggedEnum({ Closed: {}, Stepped: { delta: Schema.Number } })

const side = css.class({
  position: 'absolute',
  top: '50%',
  transform: 'translateY(-50%)',
  display: 'grid',
  placeItems: 'center',
  width: '40px',
  height: '40px',
  border: 0,
  borderRadius: 'full',
  backgroundColor: 'bg-raised',
  color: 'fg',
  cursor: 'pointer',
  boxShadow: 'raised',
  _hover: { backgroundColor: 'bg-hover' },
  _disabled: { opacity: 0.4, cursor: 'default' },
})

const styles = {
  backdrop: css.class({ position: 'fixed', inset: 0, backgroundColor: 'scrim' }),
  viewport: css.class({ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center' }),
  popup: css.class({ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, maxWidth: '92vw', maxHeight: '92vh' }),
  image: css.class({ display: 'block', maxWidth: '88vw', maxHeight: '80vh', objectFit: 'contain', borderRadius: 'lg', backgroundColor: 'bg' }),
  // A pill on the scrim: readable over it in either theme.
  caption: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    paddingBlock: 0.5,
    paddingLeft: 1.5,
    paddingRight: 0.5,
    borderRadius: 'full',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    fontSize: 'sm',
  }),
  flipped: css.class({ transform: 'scaleX(-1)' }),
  previous: classes(side, css.class({ left: '-56px', phone: { left: '4px' } })),
  next: classes(side, css.class({ right: '-56px', phone: { right: '4px' } })),
  close: css.class({
    minHeight: '32px',
    paddingInline: 1.5,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
  }),
}

const GalleryDef = Html.component({ name: 'ImageGallery', props: GalleryProps, model: Schema.Struct({}), message: GalleryMessage, events: GalleryEvents })

export const ImageGallery = GalleryDef.make({
  init: () => ({}),
  update: {
    Closed: $ => $.emit(GalleryEvents.Closed()),
    Stepped: ($, { delta }) => $.emit(GalleryEvents.Stepped({ delta })),
  },
  view: h => {
    const images = h.props.images
    const current = images[h.props.index]
    const many = images.length > 1
    return Dialog(h, {
      props: { open: current !== undefined, id: 'image-gallery' },
      onEmit: { RequestedOpen: () => undefined, RequestedClose: () => GalleryMessage.Closed(), Settled: () => undefined },
      view: (dialog: AlertDialogParts) =>
        h.div.attr('data-part', 'image-gallery').children(
          dialog.portal(h.dialog)?.children(
            dialog.backdrop(h.div.class(styles.backdrop)),
            dialog.viewport(h.div.class(styles.viewport)).children(
              dialog
                .popup(h.div.class(styles.popup))
                .on('keydown', ({ key }) =>
                  key === 'ArrowLeft' ? GalleryMessage.Stepped({ delta: -1 }) : key === 'ArrowRight' ? GalleryMessage.Stepped({ delta: 1 }) : undefined,
                )
                .children(
                  dialog.title(h.h2.class(srOnly)).children(current?.name ?? 'Image'),
                  current === undefined
                    ? []
                    : h.img.class(styles.image).attr('src', current.src).attr('alt', current.name).attr('data-gallery-image', current.uri),
                  ...(many
                    ? [
                        h.button
                          .attr('type', 'button')
                          .class(classes(styles.previous, phoneTargets))
                          .attr('aria-label', 'Previous image')
                          .attr('disabled', h.props.index === 0 ? '' : undefined)
                          .on('click', GalleryMessage.Stepped({ delta: -1 }))
                          .children(h.span.class(classes(iconMasks.chevron, styles.flipped)).attr('aria-hidden', 'true')),
                        h.button
                          .attr('type', 'button')
                          .class(classes(styles.next, phoneTargets))
                          .attr('aria-label', 'Next image')
                          .attr('disabled', h.props.index === images.length - 1 ? '' : undefined)
                          .on('click', GalleryMessage.Stepped({ delta: 1 }))
                          .children(h.span.class(iconMasks.chevron).attr('aria-hidden', 'true')),
                      ]
                    : []),
                  h.div
                    .class(styles.caption)
                    .children(
                      h.span
                        .attr('data-part', 'gallery-count')
                        .children(many ? `${h.props.index + 1} of ${images.length} · ${current?.name ?? ''}` : (current?.name ?? '')),
                      dialog
                        .initialFocus(h.button)
                        .attr('type', 'button')
                        .class(classes(styles.close, phoneTargets))
                        .attr('id', 'image-gallery-close')
                        .on('click', GalleryMessage.Closed())
                        .children('Close'),
                    ),
                ),
            ),
          ),
        ),
    })
  },
})
