import { Command, Component, Mount, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { PageFrame } from '@notrecode/runtime-contracts/page-frame'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { copyText } from '@notrecode/web-plugin/clipboard'
import { startDownload } from '@notrecode/web-plugin/download'
import { describeError } from '@notrecode/web-plugin/errors'
import type { PageThemeHost } from '@notrecode/web-plugin/page-theme'
import { Effect, Layer, Match, Schema } from 'effect'
import { fsDownload, fsReadImage, fsReadText } from '../contracts.ts'
import { isSecretFile } from '../secret-files.ts'

/**
 * One file in a browser tab of its own. It is read as the Files panel reads it (`fs.readText`, `fs.readImage`), so only
 * from the thread's workspace and the folders its reads reach, on the real path. A page an agent wrote is untrusted: it is
 * drawn in `PageFrame`, where its scripts run and reach neither the server, the network nor this page.
 */

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const isPage = (path: string) => /\.html?$/iu.test(path)
const isPicture = (path: string) => /\.(?:png|jpe?g|webp|gif)$/iu.test(path)

/** What helps beside Copy path: read again, take the file as it is, open its folder to reads, or nothing. */
const Step = Schema.Literals(['retry', 'download', 'folder', 'none'])

/** The setting that opens another folder to reads, in Settings. */
const foldersSetting = '/?view=settings&settings=config:tools&configQ=tools.readRoots'

export const Shown = UiSchema.TaggedEnum({
  Loading: {},
  Page: { source: Schema.String },
  Text: { text: Schema.String },
  Picture: { src: Schema.String },
  /** Why the file is not shown, in one line, and the step that helps. */
  Refused: { reason: Schema.String, step: Step },
})

export const FilePageMessage = UiSchema.TaggedEnum({
  Read: { shown: Shown },
  PressedRetry: {},
  PressedDownload: {},
  Downloaded: { problem: Schema.String },
  PressedCopyPath: {},
  CopiedPath: { copied: Schema.Boolean },
})

/** What the reads refuse by name; any other failure says its own words. */
const refusals = new Map([
  ['PathOutsideWorkspace', Shown.Refused({ reason: 'This file is outside the folders this project shows.', step: 'folder' })],
  ['FileNotFound', Shown.Refused({ reason: 'This file is no longer there.', step: 'retry' })],
  ['NotAFile', Shown.Refused({ reason: 'This is a folder, not a file.', step: 'retry' })],
  ['BinaryFile', Shown.Refused({ reason: 'This file has no preview.', step: 'download' })],
  ['FileTooLarge', Shown.Refused({ reason: 'This file is too big to show.', step: 'download' })],
])
export const refusal = (error: { readonly _tag: string }, path: string) =>
  // Opening its folder would not open such a file.
  error._tag === 'PathOutsideWorkspace' && isSecretFile(path)
    ? Shown.Refused({ reason: 'This file can hold a password or a key, so it is never shown here.', step: 'none' })
    : (refusals.get(error._tag) ?? Shown.Refused({ reason: describeError(error), step: 'retry' }))

const target = { thread: Schema.String, path: Schema.String }
const inputOf = (args: { readonly thread: string; readonly path: string }) =>
  args.thread === '' ? { path: args.path } : { path: args.path, thread: args.thread }

export class ReadFile extends Command.Service<ReadFile>()('file-page/ReadFile', { args: target, success: FilePageMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return args =>
        Effect.gen(function* () {
          if (isPicture(args.path)) {
            const image = yield* client.invoke(fsReadImage, inputOf(args))

            return Shown.Picture({ src: `data:${image.mediaType};base64,${image.base64}` })
          }
          const { text } = yield* client.invoke(fsReadText, inputOf(args))

          return isPage(args.path) ? Shown.Page({ source: text }) : Shown.Text({ text })
        }).pipe(
          Effect.catch(error => Effect.succeed(refusal(error, args.path))),
          Effect.map(shown => FilePageMessage.Read({ shown })),
        )
    }),
  )
}

export class SaveFile extends Command.Service<SaveFile>()('file-page/SaveFile', { args: target, success: FilePageMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return args =>
        client.invoke(fsDownload, inputOf(args)).pipe(
          Effect.flatMap(link => startDownload(link.url)),
          Effect.map(started => FilePageMessage.Downloaded({ problem: started ? '' : 'This file could not be downloaded.' })),
          Effect.catch(error => Effect.succeed(FilePageMessage.Downloaded({ problem: describeError(error) }))),
        )
    }),
  )
}

export class CopyPath extends Command.Service<CopyPath>()('file-page/CopyPath', { args: { path: Schema.String }, success: FilePageMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ path }: { readonly path: string }) => Effect.map(copyText(path), copied => FilePageMessage.CopiedPath({ copied }))),
  )
}

/** Hands the page's text to its frame once the frame's own document is there. The frame's origin is opaque, so `*` names it. */
export const WritePage = Mount.make('WritePage', { args: { source: Schema.String } }, (frame: HTMLIFrameElement, { source }) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const write = () => frame.contentWindow?.postMessage({ type: PageFrame.messageType, source }, '*')
      frame.addEventListener('load', write, { once: true })
      return write
    }),
    write => Effect.sync(() => frame.removeEventListener('load', write)),
  ).pipe(Effect.as(Component.noop)),
)

const styles = {
  // A page an agent wrote brings its own colours: it is drawn on the browser's plain light page, as when the file is opened.
  frame: css.class({ position: 'fixed', inset: 0, width: '100%', height: '100%', borderWidth: 0, colorScheme: 'light' }),
  scroll: css.class({ position: 'fixed', inset: 0, overflow: 'auto', backgroundColor: 'bg', color: 'fg' }),
  text: css.class({ margin: 0, padding: 2, fontFamily: 'mono', fontSize: 'sm', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  picture: css.class({ display: 'block', maxWidth: '100%', marginInline: 'auto' }),
  notice: css.class({
    position: 'fixed',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1.5,
    padding: 2,
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'md',
    textAlign: 'center',
  }),
  path: css.class({ maxWidth: '100%', color: 'fg-muted', fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere', userSelect: 'text' }),
  steps: css.class({ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 1 }),
}

const FilePageDef = Html.component({
  name: 'FilePage',
  props: Schema.Struct(target),
  model: Schema.Struct({ ...target, shown: Shown, problem: Schema.String, copied: Schema.Boolean }),
  message: FilePageMessage,
})

export const FilePageNoDeps = FilePageDef.make({
  init: $ => $.set({ ...$.props, shown: Shown.Loading(), problem: '', copied: false }).run(ReadFile.make($.props)),
  update: {
    Read: ($, { shown }) => $.evolve({ shown }),
    PressedRetry: $ => $.evolve({ shown: Shown.Loading(), problem: '' }).run(ReadFile.make({ thread: $.model.thread, path: $.model.path })),
    PressedDownload: $ => $.evolve({ problem: '' }).run(SaveFile.make({ thread: $.model.thread, path: $.model.path })),
    Downloaded: ($, { problem }) => $.evolve({ problem }),
    PressedCopyPath: $ => $.evolve({ problem: '', copied: false }).run(CopyPath.make({ path: $.model.path })),
    CopiedPath: ($, { copied }) => $.evolve({ copied, problem: copied ? '' : 'The browser did not allow the copy. Select the path below.' }),
  },
  view: (h, model) => {
    const name = nameOf(model.path)
    return Match.valueTags(model.shown, {
      Loading: () => h.div.class(styles.notice).attr('role', 'status').children(`Opening ${name}…`),
      Page: ({ source }) =>
        h.iframe
          .attr('sandbox', 'allow-scripts')
          .attr('src', PageFrame.path)
          .attr('referrerpolicy', 'no-referrer')
          .attr('aria-label', name)
          .attr('data-file-page', 'page')
          .class(styles.frame)
          .onMount(WritePage({ source })),
      Text: ({ text }) => h.div.class(styles.scroll).attr('data-file-page', 'text').children(h.pre.class(styles.text).children(text)),
      Picture: ({ src }) =>
        h.div.class(styles.scroll).attr('data-file-page', 'picture').children(h.img.class(styles.picture).attr('src', src).attr('alt', name)),
      Refused: ({ reason, step }) =>
        h.div
          .class(styles.notice)
          .attr('role', 'alert')
          .attr('data-file-page', 'refused')
          .children(
            h.div.children(model.problem === '' ? reason : model.problem),
            h.div.class(styles.path).attr('data-file-page', 'path').children(model.path),
            step === 'folder' && h.div.children('To open it here, add its folder to Read roots in Settings, then load this page again.'),
            h.div.class(styles.steps).children(
              step === 'retry' &&
                h.button.attr('type', 'button').class(buttonClasses.secondarySm).on('click', FilePageMessage.PressedRetry()).children('Try again'),
              step === 'download' &&
                h.button.attr('type', 'button').class(buttonClasses.secondarySm).on('click', FilePageMessage.PressedDownload()).children('Download'),
              h.button
                .attr('type', 'button')
                .class(buttonClasses.secondarySm)
                .on('click', FilePageMessage.PressedCopyPath())
                .children(model.copied ? 'Copied' : 'Copy path'),
              step === 'folder' && h.a.attr('href', foldersSetting).class(buttonClasses.secondarySm).children('Open Read roots'),
            ),
          ),
    })
  },
})

const FilePage = FilePageNoDeps.pipe(Component.provide([ReadFile.layer, SaveFile.layer, CopyPath.layer]))

export const mountFilePage = (options: {
  readonly path: string
  readonly thread: string
  readonly container: HTMLElement
  readonly resources: Layer.Layer<KernelClient | PageThemeHost>
}) =>
  Effect.scoped(
    Layer.build(options.resources).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          document.title = nameOf(options.path)
        }),
      ),
      Effect.flatMap(context =>
        BrowserHost.mountEffect(FilePage, { path: options.path, thread: options.thread }, options.container).pipe(Effect.provide(context)),
      ),
      Effect.andThen(Effect.never),
    ),
  )
