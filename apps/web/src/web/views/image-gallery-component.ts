import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { type AlertDialogParts, Dialog } from '@effect/ui-kit'
import { Schema } from 'effect'
import { classes, phoneTargets, srOnly } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { ImageAction, inlineImageMenu } from './image-menu-component.ts'
import { closeGlyph } from '@maocode/web-plugin/dialog-chrome'

/**
 * DSH's image gallery: a thread's images at full size, one at a time, opened from a thumbnail in a sent message or an
 * image a message names. ← and → (or the side buttons) walk every image the thread holds, in the order they were sent
 * or named, and the strip under it (DSH's r5-img3) jumps to any of them; a press outside, Escape or Close shuts it. A
 * plain dialog, loaded with the first opened image. The thread view owns which image is open (`page.thread.image.*`),
 * so this draws and reports: a jump is a step by the distance to it. An image still being read draws an empty frame.
 */

/**
 * An image's number among the images of its message or of the draft, as a message's "Image 2" names it (owner round
 * 33); `null` for an image a message only names.
 */
const Place = Schema.Struct({ number: Schema.Number, of: Schema.Number })

const Image = Schema.Struct({ uri: Schema.String, name: Schema.String, src: Schema.String, place: Schema.NullOr(Place) })

const numbered = (image: typeof Image.Type) => (image.place === null ? image.name : `Image ${image.place.number}, ${image.name}`)

/** An image's right-click menu while the gallery is open: drawn inside the dialog, which sits in the page's top layer. */
const OpenMenu = Schema.Struct({ uri: Schema.String, x: Schema.Number, y: Schema.Number, revealable: Schema.Boolean })

const GalleryProps = Schema.Struct({ images: Schema.Array(Image), index: Schema.Number, menu: Schema.NullOr(OpenMenu) })

const GalleryMessage = UiSchema.TaggedEnum({
  Closed: {},
  Stepped: { delta: Schema.Number },
  /** A right click on the shown image or a strip thumbnail: the thread view opens the image's menu at the pointer. */
  OpenedMenu: { uri: Schema.String, x: Schema.Number, y: Schema.Number },
  PickedMenu: { action: ImageAction },
  ClosedMenu: {},
})

const GalleryEvents = UiSchema.TaggedEnum({
  Closed: {},
  Stepped: { delta: Schema.Number },
  OpenedMenu: { uri: Schema.String, x: Schema.Number, y: Schema.Number },
  PickedMenu: { action: ImageAction },
  ClosedMenu: {},
})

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

const thumbBox = { width: '64px', height: '44px', borderRadius: 'sm', phone: { width: '48px', height: '36px' } } as const

const styles = {
  backdrop: css.class({ position: 'fixed', inset: 0, backgroundColor: 'backdrop' }),
  viewport: css.class({ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center' }),
  popup: css.class({ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, maxWidth: '92vw', maxHeight: '92vh' }),
  image: css.class({ display: 'block', maxWidth: '88vw', maxHeight: '80vh', objectFit: 'contain', borderRadius: 'lg', backgroundColor: 'bg' }),
  // A card on the scrim: readable over it in either theme.
  caption: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    paddingBlock: 0.5,
    paddingLeft: 1.5,
    paddingRight: 0.5,
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    fontSize: 'sm',
  }),
  pending: css.class({
    display: 'grid',
    placeItems: 'center',
    width: 'min(480px, 80vw)',
    height: '300px',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    fontSize: 'sm',
  }),
  strip: css.class({
    position: 'fixed',
    bottom: '16px',
    left: '50%',
    transform: 'translateX(-50%)',
    display: 'flex',
    gap: 0.5,
    maxWidth: '92vw',
    padding: 0.5,
    overflowX: 'auto',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
  }),
  thumb: css.class({
    flex: 'none',
    display: 'block',
    padding: 0,
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    cursor: 'pointer',
    _hover: { borderColor: 'border-strong' },
    '&[aria-current="true"]': { borderColor: 'accent' },
    // Each message's images (and the draft's) are one run, numbered from 1: a gap sets the next run apart.
    '&[data-run-start]:not(:first-child)': { marginLeft: 1.5 },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
  }),
  thumbFrame: css.class({ position: 'relative', display: 'block' }),
  thumbNumber: css.class({
    position: 'absolute',
    left: '2px',
    bottom: '2px',
    minWidth: '16px',
    paddingInline: 0.5,
    borderRadius: 'sm',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    fontSize: '2xs',
    lineHeight: 'tight',
    textAlign: 'center',
    fontVariantNumeric: 'tabular-nums',
  }),
  thumbImage: css.class(thumbBox, { display: 'block', objectFit: 'cover', backgroundColor: 'bg-muted' }),
  thumbEmpty: css.class(thumbBox, { display: 'block', backgroundColor: 'bg-muted' }),
  flipped: css.class({ transform: 'scaleX(-1)' }),
  previous: classes(side, css.class({ left: '-56px', phone: { left: '4px' } })),
  next: classes(side, css.class({ right: '-56px', phone: { right: '4px' } })),
  // A square on the scrim, the page's × in it: a ghost square would vanish over a dark picture.
  close: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    width: '32px',
    height: '32px',
    padding: 0,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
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
    OpenedMenu: ($, { uri, x, y }) => $.emit(GalleryEvents.OpenedMenu({ uri, x, y })),
    PickedMenu: ($, { action }) => $.emit(GalleryEvents.PickedMenu({ action })),
    ClosedMenu: $ => $.emit(GalleryEvents.ClosedMenu()),
  },
  view: h => {
    const images = h.props.images
    const current = images[h.props.index]
    const many = images.length > 1
    const menu = h.props.menu
    return Dialog(h, {
      props: { open: current !== undefined, id: 'image-gallery' },
      // Escape with the menu open closes the menu, not the gallery under it.
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => (menu === null ? GalleryMessage.Closed() : GalleryMessage.ClosedMenu()),
        Settled: () => undefined,
      },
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
                    : current.src === ''
                      ? h.div.class(styles.pending).attr('aria-busy', 'true').attr('data-gallery-image', current.uri).children('Reading the image…')
                      : h.img
                          .class(styles.image)
                          .attr('src', current.src)
                          .attr('alt', current.name)
                          .attr('data-gallery-image', current.uri)
                          .on('contextmenu', ({ x, y }) => GalleryMessage.OpenedMenu({ uri: current.uri, x, y }), { preventDefault: true }),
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
                        .children(
                          current === undefined
                            ? ''
                            : current.place === null
                              ? many
                                ? `${h.props.index + 1} of ${images.length} · ${current.name}`
                                : current.name
                              : `Image ${current.place.number} of ${current.place.of} · ${current.name}`,
                        ),
                      dialog
                        .initialFocus(h.button)
                        .attr('type', 'button')
                        .class(classes(styles.close, phoneTargets))
                        .attr('id', 'image-gallery-close')
                        .attr('aria-label', 'Close')
                        .on('click', GalleryMessage.Closed())
                        .children(closeGlyph(h)),
                    ),
                  ...(many
                    ? [
                        h.div
                          .class(styles.strip)
                          .attr('role', 'group')
                          .attr('aria-label', 'Images')
                          .attr('data-part', 'gallery-strip')
                          .children(
                            ...images.map((image, index) =>
                              h.button
                                .key(image.uri)
                                .attr('type', 'button')
                                .class(styles.thumb)
                                .attr('data-gallery-thumb', image.uri)
                                .attr('aria-label', numbered(image))
                                .attr('aria-current', index === h.props.index ? 'true' : undefined)
                                .attr('data-run-start', image.place?.number === 1 ? '' : undefined)
                                .on('click', GalleryMessage.Stepped({ delta: index - h.props.index }))
                                .on('contextmenu', ({ x, y }) => GalleryMessage.OpenedMenu({ uri: image.uri, x, y }), { preventDefault: true })
                                .children(
                                  h.span
                                    .class(styles.thumbFrame)
                                    .children(
                                      image.src === ''
                                        ? h.span.class(styles.thumbEmpty)
                                        : h.img.class(styles.thumbImage).attr('src', image.src).attr('alt', '').attr('aria-hidden', 'true'),
                                      image.place === null
                                        ? null
                                        : h.span
                                            .class(styles.thumbNumber)
                                            .attr('data-part', 'thumb-number')
                                            .attr('aria-hidden', 'true')
                                            .children(String(image.place.number)),
                                    ),
                                ),
                            ),
                          ),
                      ]
                    : []),
                ),
            ),
            // In the dialog, after its viewport: the modal makes everything outside it inert (owner round 12).
            menu === null
              ? null
              : inlineImageMenu(h, {
                  ...menu,
                  pick: action => GalleryMessage.PickedMenu({ action }),
                  close: GalleryMessage.ClosedMenu(),
                }),
          ),
        ),
    })
  },
})
