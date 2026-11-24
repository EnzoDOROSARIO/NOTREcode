import { Schema, Stream } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import type { FileRef } from '../timeline.ts'
import { scopedId } from '../id-scope.ts'

/** A file picked, dropped or pasted into the composer, read as a data URL until the message is sent. */
export const Pending = Schema.Struct({ name: Schema.String, mediaType: Schema.String, size: Schema.Number, dataUrl: Schema.String })
export type Pending = typeof Pending.Type

/** A browser `File` in a Message: never encoded, only checked, so the Message union keeps decoding without services. */
export const PickedFile = Schema.declare(
  (value: unknown): value is globalThis.File => typeof globalThis.File !== 'undefined' && value instanceof globalThis.File,
)

/** The artifact store's default limit; the server enforces its configured one. */
export const maxBytes = 20 * 1024 * 1024
export const maxPending = 16

const imageTypes: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const isImage = (mediaType: string) => imageTypes.has(mediaType)

/**
 * Images pasted while this thread's composer has focus (text pastes go to the textarea as usual): every thread tab
 * listens, so the paste goes to the panel whose composer holds the focus.
 */
const pastedFiles = (threadId: string): Stream.Stream<ReadonlyArray<globalThis.File>> =>
  typeof document === 'undefined'
    ? Stream.empty
    : Stream.fromEventListener<ClipboardEvent>(document, 'paste').pipe(
        Stream.filter(() => {
          const composer = document.activeElement?.closest('[data-part="composer"]')
          return composer !== null && composer !== undefined && composer.closest('[data-thread-panel]')?.getAttribute('data-thread-panel') === threadId
        }),
        Stream.map(event => [...(event.clipboardData?.files ?? [])]),
        Stream.filter(files => files.length > 0),
      )

const sizeLabel = (size: number) => (size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`)

const styles = {
  tray: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, paddingInline: 2, paddingTop: 1 }),
  chip: css.class({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    maxWidth: '220px',
    minHeight: '44px',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
    fontSize: 'xs',
    color: 'fg-muted',
  }),
  chipName: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg' }),
  chipMeta: css.class({ flex: 'none', whiteSpace: 'nowrap' }),
  thumb: css.class({ flex: 'none', width: '36px', height: '36px', borderRadius: 'md', objectFit: 'cover', backgroundColor: 'bg' }),
  remove: css.class({
    flex: 'none',
    minWidth: '28px',
    minHeight: '28px',
    border: 0,
    borderRadius: 'full',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { minWidth: '44px', minHeight: '44px' },
  }),
  files: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'flex-end', gap: 1, marginBottom: 0.5 }),
  image: css.class({
    display: 'block',
    maxWidth: 'min(240px, 70vw)',
    maxHeight: '240px',
    borderRadius: 'lg',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    objectFit: 'contain',
    backgroundColor: 'bg-muted',
  }),
  placeholder: css.class({ width: '120px', height: '90px', borderRadius: 'lg', backgroundColor: 'bg-muted' }),
}

/** The files waiting to be sent, each with a preview (images) or its type, and a remove button. */
const trayView = <Message>(pending: ReadonlyArray<Pending>, remove: (index: number) => Message, h: HtmlBuilder<Message>): Html =>
  pending.length === 0
    ? h.div([h.Id(scopedId('attachment-tray')), h.Hidden(true)], [])
    : h.ul(
        [h.Id(scopedId('attachment-tray')), h.Class(styles.tray), h.AriaLabel('Attachments')],
        pending.map((file, index) =>
          h.li(
            [h.Class(styles.chip), h.DataAttribute('part', 'pending-file')],
            [
              ...(isImage(file.mediaType) ? [h.img([h.Class(styles.thumb), h.Src(file.dataUrl), h.Alt('')])] : []),
              h.span([h.Class(styles.chipName), h.Title(file.name)], [file.name]),
              h.span([h.Class(styles.chipMeta)], [sizeLabel(file.size)]),
              h.button([h.Type('button'), h.Class(`${styles.remove} ${phoneTargets}`), h.AriaLabel(`Remove ${file.name}`), h.OnClick(remove(index))], ['×']),
            ],
          ),
        ),
      )

/** A sent message's files: images as thumbnails once loaded, everything else as a chip with its name and size. */
const filesView = <Message>(files: ReadonlyArray<FileRef>, thumbs: Readonly<Record<string, string>>, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class(styles.files), h.DataAttribute('part', 'message-files')],
    files.map(file => {
      const thumb = thumbs[file.uri]
      if (isImage(file.mediaType))
        return thumb === undefined || thumb === ''
          ? h.div([h.Class(styles.placeholder), h.AriaLabel(file.name), h.DataAttribute('part', 'file-loading')], [])
          : h.img([h.Class(styles.image), h.Src(thumb), h.Alt(file.name), h.Title(file.name), h.DataAttribute('part', 'file-image')])
      return h.span(
        [h.Class(styles.chip), h.DataAttribute('part', 'file-chip'), h.Title(file.mediaType)],
        [h.span([h.Class(styles.chipName)], [file.name]), ...(file.size === undefined ? [] : [h.span([h.Class(styles.chipMeta)], [sizeLabel(file.size)])])],
      )
    }),
  )

/** The composer's attachment tray, the timeline's file row, and what decides an image and a paste. */
export class Attachments {
  static readonly isImage = isImage
  static readonly pasted = pastedFiles
  static readonly tray = trayView
  static readonly files = filesView
}
