import { Command, Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button, Menu, MenuTrigger } from '@effect/ui-kit'
import { iconMasks, isMask } from '@maocode/web-plugin/icons'
import { pageMenuItems } from '@maocode/web-plugin/menu-items'
import { pagePathOpeners } from '@maocode/web-plugin/path-openers'
import { type DiffFile, type DiffLine } from '../contracts.ts'
import { ThreadDiff, reviewsMarkViewed, reviewsThreadDiff } from '../thread-diff.ts'
import { diffColors } from './diff-colors.ts'
import { Effect, Schema, Stream } from 'effect'
import { classes, inlineError, settingsNote, settingsPanel, truncate } from '@maocode/web-plugin/design'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { ThreadId, islandParams } from '@maocode/web-plugin/island-params'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { TextKit } from '@maocode/runtime-contracts/text'
import { fsReadImage } from '@maocode/tools-core/contracts'

/**
 * The Review panel (`plans/work/ui-parity.md`): one thread's whole change set — `reviews.threadDiff` against the base its
 * workspace branched from — as a file tree over a diff, with a line comment input on every line. A comment is an
 * annotation draft on the file's line (`annotations.add`, called by id so the annotations plugin stays optional): the
 * same draft list the Files panel's comments and the timeline's annotations join, sent with the person's next message. An Effect UI island whose `threadId` is a panel param (`IslandParams`), so two threads'
 * panels read their own change set.
 *
 * `n` and `N` walk the selected file's hunks, scoped to the panel: the section handles the keydown of anything focused
 * inside it, which is this runtime's form of Foldkit's `OnKeyDownPreventDefault` (`views/thread-list-body.ts`), and the
 * hunk a key moved to is revealed inside this pane's own scroll lane (`RevealHunk`), focus left where it was. Split is
 * a wide-screen reading — the toggle is not drawn under 768 px (DESIGN.md, "Phone"), where one panel is one column — and
 * a split row drawn at 390 px (a window narrowed after the toggle) folds its read-only aside away, leaving one column
 * with the line a comment anchors on.
 */

/** The side a comment anchors on: `old` for a deleted line, `new` for anything else. */
const Side = Schema.Literals(['new', 'old'])
type Side = typeof Side.Type

/** The comment input the model holds open: one line of one file, so two lines never share an editor. */
const Editor = Schema.Struct({ file: Schema.String, line: Schema.Int, side: Side })
type Editor = typeof Editor.Type

/** A comment waiting on a line of the change set: an annotation draft that names a file (`annotations.list`). */
const LineComment = Schema.Struct({ id: Schema.String, path: Schema.String, startLine: Schema.Int, side: Side, comment: Schema.String })
type LineComment = typeof LineComment.Type

const DraftsAnswer = Schema.Struct({ annotations: Schema.Array(LineComment) })

export const ReviewMessage = UiSchema.TaggedEnum({
  /** The change set and the comments waiting on it; `comments` is null without the annotations plugin: no comment input. */
  Loaded: { diff: ThreadDiff, comments: Schema.NullOr(Schema.Array(LineComment)) },
  /** The panel was opened without its `threadId` param: its one note is the hint that names it. */
  Refused: { hint: Schema.String },
  SelectedFile: { path: Schema.String },
  ToggledLayout: { layout: Schema.Literals(['unified', 'split']) },
  /** `n` moves forward, `N` backward; the hunk index wraps inside the selected file. */
  MovedHunk: { delta: Schema.Int },
  OpenedEditor: { file: Schema.String, line: Schema.Int, side: Side },
  ClosedEditor: {},
  DraftedComment: { body: Schema.String },
  SubmittedComment: {},
  Commented: {},
  Failed: { message: Schema.String },
  /** The Viewed checkbox (or `v`) flipped one file's mark: drawn at once, written by `MarkViewed`. */
  ToggledViewed: { path: Schema.String },
  MarkedViewed: {},
  /** The mark was not written: the files go back to what they were, and the reason shows. */
  ViewedFailed: { message: Schema.String, paths: Schema.Array(Schema.String), viewed: Schema.Boolean },
  /** A changed image of the thread workspace, read for the file shown: a data URL the panel draws as it is. */
  ImageLoaded: { path: Schema.String, src: Schema.String, bytes: Schema.Int },
  /** The image could not be read (too large, gone since the diff): the file keeps its binary note and says why. */
  ImageFailed: { path: Schema.String, message: Schema.String },
  /** A file's ⋯ pressed, or its row right-clicked: the plugins' entries for that file open, or close. */
  ToggledFileMenu: { path: Schema.String },
  ClosedFileMenu: {},
  /** A plugin's file entry picked (`MenuItem` on `file`): the page runs its command (no `page.`), filled for the file. */
  PickedFileEntry: { command: Schema.String, input: Schema.Record(Schema.String, Schema.Json) },
  /** The diff head's open pressed: the page runs the opener a plugin declares for the file (`PathOpener`), at its line. */
  OpenedFile: { command: Schema.String, input: Schema.Record(Schema.String, Schema.Json) },
})

/** The parameters this panel reads: the thread whose change set it shows. */
const ThreadParams = Schema.Struct({ threadId: ThreadId })

/** `reviews.threadDiff` and the person's comments on its lines (annotation drafts naming a file). */
export class LoadThreadDiff extends Command.Service<LoadThreadDiff>()('review-island/LoadThreadDiff', {
  args: {},
  success: ReviewMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      // The panel's params are fixed when its host builds this layer: the panel is refused here, not retried later.
      const params = yield* IslandParams
      return () =>
        islandParams(ThreadParams).pipe(
          Effect.provideService(IslandParams, params),
          Effect.flatMap(({ threadId }) =>
            Effect.all(
              [
                client.invoke(reviewsThreadDiff, { threadId }),
                client.invokeById('annotations.list', { threadId }).pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(DraftsAnswer)),
                  Effect.map(answer => answer.annotations.filter(draft => draft.path !== '')),
                  Effect.orElseSucceed(() => null),
                ),
              ],
              { concurrency: 'unbounded' },
            ).pipe(
              Effect.match({
                onSuccess: ([diff, comments]) => ReviewMessage.Loaded({ diff, comments }),
                onFailure: error => ReviewMessage.Failed({ message: describeError(error) }),
              }),
            ),
          ),
          Effect.catchTag('maocode/web/IslandParamsInvalid', error => Effect.succeed(ReviewMessage.Refused({ hint: error.hint }))),
        )
    }),
  )
}

/** A line comment: an annotation draft quoting the line (`annotations.add`), sent with the person's next message. */
export class Comment extends Command.Service<Comment>()('review-island/Comment', {
  args: {
    threadId: Schema.String,
    file: Schema.String,
    line: Schema.Int,
    side: Side,
    text: Schema.String,
    body: Schema.String,
  },
  success: ReviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (input: {
        readonly threadId: string
        readonly file: string
        readonly line: number
        readonly side: Side
        readonly text: string
        readonly body: string
      }) =>
        client
          .invokeById('annotations.add', {
            threadId: input.threadId,
            text: input.text,
            comment: input.body,
            path: input.file,
            startLine: input.line,
            side: input.side,
          })
          .pipe(Effect.match({ onSuccess: () => ReviewMessage.Commented(), onFailure: error => ReviewMessage.Failed({ message: describeError(error) }) }))
    }),
  )
}

/**
 * `fs.readImage` in the thread's workspace: the changed image as the agent left it, drawn instead of a binary placeholder
 * as GitHub's image diff and DSH's image-preview do. The read is the tools plugin's, so it refuses what it always refuses
 * (paths outside the workspace, other types, files over its size limit).
 */
export class LoadImage extends Command.Service<LoadImage>()('review-island/LoadImage', {
  args: { threadId: Schema.String, path: Schema.String },
  success: ReviewMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (input: { readonly threadId: string; readonly path: string }) =>
        client.invoke(fsReadImage, { path: input.path, thread: input.threadId }).pipe(
          Effect.match({
            onSuccess: image => ReviewMessage.ImageLoaded({ path: input.path, src: `data:${image.mediaType};base64,${image.base64}`, bytes: image.bytes }),
            onFailure: error => ReviewMessage.ImageFailed({ path: input.path, message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The file types `fs.readImage` draws, by extension. */
const imagePath = /\.(png|jpe?g|webp|gif)$/i

/** A file whose new version is an image the workspace still holds: added, modified or renamed, never deleted. */
const isDrawnImage = (file: { readonly path: string; readonly status: DiffFile['status']; readonly binary: boolean }): boolean =>
  file.binary && file.status !== 'deleted' && imagePath.test(file.path)

/** A file to mark: its path and the version of its change the reviewer saw. */
const ViewedTarget = Schema.Struct({ path: Schema.String, fingerprint: Schema.String })

/** `reviews.markViewed`: the Viewed mark of files at the version shown; the panel drew the flip already. */
export class MarkViewed extends Command.Service<MarkViewed>()('review-island/MarkViewed', {
  args: { threadId: Schema.String, files: Schema.Array(ViewedTarget), viewed: Schema.Boolean },
  success: ReviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (input: { readonly threadId: string; readonly files: ReadonlyArray<typeof ViewedTarget.Type>; readonly viewed: boolean }) =>
        client.invoke(reviewsMarkViewed, { threadId: input.threadId, files: input.files, viewed: input.viewed }).pipe(
          Effect.match({
            onSuccess: () => ReviewMessage.MarkedViewed(),
            onFailure: error => ReviewMessage.ViewedFailed({ message: describeError(error), paths: input.files.map(file => file.path), viewed: !input.viewed }),
          }),
        )
    }),
  )
}

/** A file row of the tree: a list row (32 px, 44 on a phone), its selection carried by the fill. */
const fileBase = {
  display: 'flex',
  alignItems: 'center',
  gap: 1,
  width: '100%',
  minWidth: 0,
  minHeight: '32px',
  paddingBlock: 0.25,
  paddingInline: 0.75,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'transparent',
  borderRadius: 'sm',
  backgroundColor: 'transparent',
  color: 'fg',
  fontFamily: 'mono',
  fontSize: 'xs',
  textAlign: 'left',
  cursor: 'pointer',
  phone: { minHeight: '44px' },
  _hover: { backgroundColor: 'bg-hover' },
} as const

/** One diff line: a control that opens its comment input, so it is a target at both densities. */
const lineBase = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 0.5,
  width: '100%',
  minWidth: 0,
  paddingBlock: 0.25,
  paddingInline: 0.5,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'transparent',
  borderRadius: 'xs',
  backgroundColor: 'transparent',
  color: 'fg',
  fontFamily: 'mono',
  fontSize: 'xs',
  lineHeight: 'code',
  textAlign: 'left',
  cursor: 'pointer',
  phone: { minHeight: '44px' },
  _hover: { backgroundColor: 'bg-hover' },
} as const

/** The other revision's cell of a split row: the same line, read-only, and out of the way on a phone. */
const asideBase = {
  display: 'none',
  alignItems: 'flex-start',
  gap: 0.5,
  minWidth: 0,
  paddingBlock: 0.25,
  paddingInline: 0.5,
  color: 'fg-muted',
  fontFamily: 'mono',
  fontSize: 'xs',
  lineHeight: 'code',
  wide: { display: 'flex' },
} as const

/**
 * The panel reads its own width, never the window's: a dock pane is 360 px wide inside a 1280 px window, where no media
 * query knows that the review is narrow. The section is a query container, and every `@container review-pane
 * (max-width: 520px)` rule below answers the pane the review is docked in. The condition is written out at each use:
 * the extractor folds a style object's keys only when they are literals.
 */
const styles = {
  /** The panel as its own query container, so the rules below measure this section, whichever dock holds it. */
  panel: css.class({ containerType: 'inline-size', containerName: 'review-pane', minWidth: 0 }),
  header: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    gap: 1.5,
    color: 'fg-muted',
    fontFamily: 'mono',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
  }),
  totals: css.class({ color: 'fg', fontSize: 'sm' }),
  added: diffColors.added,
  removed: diffColors.removed,
  base: css.class({ color: 'fg-subtle' }),
  progress: css.class({ color: 'fg', fontVariantNumeric: 'tabular-nums' }),
  columns: css.class({
    display: 'grid',
    gridTemplateColumns: '1fr',
    gap: 2,
    minWidth: 0,
    wide: { gridTemplateColumns: 'minmax(160px, 240px) 1fr' },
    // A pane narrower than two columns stacks them: the changed files first, the diff under them.
    '@container review-pane (max-width: 520px)': { gridTemplateColumns: '1fr' },
  }),
  tree: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0, padding: 0, minWidth: 0, listStyle: 'none' }),
  /** A narrow pane keeps the tree compact: its own short list, so the diff below it is reachable without scrolling past it. */
  treeNav: css.class({ '@container review-pane (max-width: 520px)': { maxHeight: '38vh', overflowY: 'auto' } }),
  /** A folder's own list: one step in from its label, so `src/lib/app.ts` reads as three levels. */
  treeIn: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    margin: 0,
    padding: 0,
    paddingLeft: 1.5,
    minWidth: 0,
    listStyle: 'none',
  }),
  folder: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  folderName: css.class({ color: 'fg-muted', fontFamily: 'mono', fontSize: 'xs', paddingBlock: 0.25, paddingInline: 0.75, overflowWrap: 'anywhere' }),
  file: css.class(fileBase),
  fileItem: css.class({ display: 'flex', alignItems: 'center', gap: 0.25, minWidth: 0 }),
  // Shown with the row's pointer or focus, or while its menu is open; always on a touch screen (DSH's row ⋯).
  fileMore: css.class({
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    cursor: 'pointer',
    opacity: 0,
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _groupHover: { opacity: 1 },
    '&:focus-visible, &[aria-expanded="true"]': { opacity: 1 },
    touch: { opacity: 1 },
    phone: { width: '44px', height: '44px', opacity: 1 },
  }),
  menuPositioner: css.class({
    margin: 0,
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    overflow: 'visible',
    zIndex: 30,
    '&:not([style*="--anchor-width"])': { opacity: 0, pointerEvents: 'none' },
  }),
  menuPopup: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 'px',
    minWidth: '200px',
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  menuEntry: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    minHeight: '32px',
    paddingInline: 1.25,
    borderRadius: 'md',
    fontFamily: 'sans',
    fontSize: 'sm',
    cursor: 'pointer',
    userSelect: 'none',
    outline: 'none',
    '&[data-highlighted]': { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  menuLabel: css.class({ flex: 1, minWidth: 0 }),
  fileOn: css.class(fileBase, { backgroundColor: 'bg-muted', borderColor: 'border' }),
  letter: css.class({ flex: 'none', width: '16px', fontWeight: 'medium' }),
  letterAdded: css.class({ color: 'success-ink' }),
  letterModified: css.class({ color: 'warning-ink' }),
  letterDeleted: css.class({ color: 'danger-ink' }),
  letterRenamed: css.class({ color: 'accent-ink' }),
  /**
   * The path leads its row. A wide tree is 240 px at most, so it ends in an ellipsis (the row's `title` holds the whole
   * text); a narrow pane has the width for the whole path, and wraps it instead of hiding its tail.
   */
  path: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'fg',
    '@container review-pane (max-width: 520px)': { overflow: 'visible', whiteSpace: 'normal', overflowWrap: 'anywhere' },
  }),
  /** The path a rename came from: no room for it in a 240 px tree, so a narrow pane is where it is read. */
  /** A viewed file steps back in the tree, so what is left to read stands out (GitHub, VS Code's PR tree). */
  pathViewed: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'fg-subtle',
    '@container review-pane (max-width: 520px)': { overflow: 'visible', whiteSpace: 'normal', overflowWrap: 'anywhere' },
  }),
  viewedMark: css.class({ flex: 'none', color: 'success-ink' }),
  /** GitHub's Viewed checkbox at the file's head: a bordered control the size of the small buttons beside it. */
  viewed: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    paddingInline: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    color: 'fg-muted',
    fontSize: 'xs',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
    _hover: { backgroundColor: 'bg-hover' },
  }),
  viewedOn: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    paddingInline: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg',
    fontSize: 'xs',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
    _hover: { backgroundColor: 'bg-hover' },
  }),
  oldPath: css.class({ display: 'none', color: 'fg-muted', '@container review-pane (max-width: 520px)': { display: 'inline' } }),
  counts: css.class({ flex: 'none', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  binary: css.class({ flex: 'none', color: 'fg-subtle' }),
  diff: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }),
  fileHead: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, minWidth: 0 }),
  fileTitle: css.class({ flex: '1 1 160px', minWidth: 0, fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  // Split is a wide-screen reading: a phone draws one column, so the toggle says nothing there (DESIGN.md, "Phone").
  layouts: css.class({ display: 'flex', flex: 'none', gap: 0.5, phone: { display: 'none' } }),
  hunks: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }),
  hunk: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    minWidth: 0,
    borderLeftWidth: '2px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'border',
    paddingLeft: 0.5,
  }),
  hunkOn: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    minWidth: 0,
    borderLeftWidth: '2px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'accent',
    paddingLeft: 0.5,
  }),
  hunkHead: css.class({
    margin: 0,
    paddingBlock: 0.5,
    paddingInline: 0.75,
    backgroundColor: 'bg-code',
    borderRadius: 'xs',
    color: 'fg-muted',
    fontFamily: 'mono',
    fontSize: 'xs',
    overflowWrap: 'anywhere',
  }),
  hunkHeadOn: css.class({
    margin: 0,
    paddingBlock: 0.5,
    paddingInline: 0.75,
    backgroundColor: 'accent-subtle',
    borderRadius: 'xs',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'xs',
    overflowWrap: 'anywhere',
  }),
  line: css.class(lineBase),
  lineAdded: css.class(lineBase, { backgroundColor: 'success-subtle' }),
  lineDeleted: css.class(lineBase, { backgroundColor: 'danger-subtle' }),
  lineOn: css.class(lineBase, { borderColor: 'accent' }),
  splitRow: css.class({ display: 'grid', gridTemplateColumns: '1fr', gap: 0.5, minWidth: 0, wide: { gridTemplateColumns: '1fr 1fr' } }),
  aside: css.class(asideBase),
  gutter: css.class({ flex: 'none', width: '32px', color: 'fg-subtle', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }),
  sign: css.class({ flex: 'none', width: '8px', color: 'fg-muted' }),
  /**
   * One line's text: code is read as it was written, so a long line scrolls inside its own cell rather than wrapping
   * mid-token and pushing the pane wide. The number and the sign stay put, and the comment input under the row is
   * outside the scroller, so it never slides away with the line.
   */
  text: css.class({ flex: '1 1 auto', minWidth: 0, whiteSpace: 'pre', overflowX: 'auto', overflowY: 'hidden' }),
  empty: css.class({ flex: '1 1 auto', minWidth: 0 }),
  editor: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    marginTop: 0.25,
    paddingBlock: 0.5,
    paddingInline: 0.75,
    backgroundColor: 'bg-muted',
    borderRadius: 'sm',
  }),
  input: css.class({
    flex: '1 1 160px',
    minWidth: 0,
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    phone: { minHeight: '44px' },
  }),
  /** Add and Cancel wrap as one pair: a narrow pane moves both to the next line, never one away from the other. */
  editorActions: css.class({ display: 'flex', flex: 'none', alignItems: 'center', gap: 1 }),
  comment: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    marginTop: 0.25,
    marginLeft: 1.5,
    paddingBlock: 0.5,
    paddingInline: 0.75,
    backgroundColor: 'bg-raised',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    fontSize: 'xs',
  }),
  commentHead: css.class({ color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  /** GitHub's image diff: the image on a quiet checkerboard, so a transparent PNG reads, never wider than the pane. */
  imageFrame: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 0.5,
    minWidth: 0,
    margin: 0,
  }),
  image: css.class({
    display: 'block',
    maxWidth: '100%',
    maxHeight: '70vh',
    height: 'auto',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    backgroundImage: 'repeating-conic-gradient(var(--mao-color-bg-hover) 0% 25%, transparent 0% 50%)',
    backgroundSize: '16px 16px',
  }),
  imageMeta: css.class({ color: 'fg-subtle', fontFamily: 'mono', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  commentBody: css.class({ margin: 0, color: 'fg', fontSize: 'sm', overflowWrap: 'anywhere' }),
}

/** The letter a reviewer scans the tree by, per file status. */
const letter = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' } satisfies Record<DiffFile['status'], string>
const letterStyle = {
  added: styles.letterAdded,
  modified: styles.letterModified,
  deleted: styles.letterDeleted,
  renamed: styles.letterRenamed,
} satisfies Record<DiffFile['status'], string>
/** One diff line's tone: an added line reads green, a deleted one red, a context line the page's text. */
const lineStyle = { context: styles.line, add: styles.lineAdded, delete: styles.lineDeleted } satisfies Record<DiffLine['kind'], string>
const sign = { context: ' ', add: '+', delete: '-' } satisfies Record<DiffLine['kind'], string>

const ReviewModel = Schema.Struct({
  threadId: Schema.String,
  diff: Schema.NullOr(ThreadDiff),
  /** The file the diff below shows; `''` until the first read lands. */
  file: Schema.String,
  layout: Schema.Literals(['unified', 'split']),
  /** The hunk the keys move inside the selected file. */
  hunk: Schema.Int,
  /** How many times `n`/`N` moved the hunk: the reveal follows it, so a reload or a file switch never scrolls a lane. */
  reveal: Schema.Int,
  editing: Schema.NullOr(Editor),
  draft: Schema.String,
  note: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
  /** The changed image of the file shown, once read; `src` is `''` while the read is out. */
  image: Schema.NullOr(Schema.Struct({ path: Schema.String, src: Schema.String, bytes: Schema.Int, error: Schema.String })),
  /** The file whose menu is open; `''` for none. */
  menu: Schema.String,
  /** The person's comments on the change set's lines; null without the annotations plugin (no comment input then). */
  comments: Schema.NullOr(Schema.Array(LineComment)),
})

type ReviewModel = typeof ReviewModel.Type
type FileRow = ThreadDiff['files'][number]
type LineRow = typeof DiffLine.Type
type CommentRow = LineComment

const ReviewDef = Html.component({ name: 'Review', model: ReviewModel, message: ReviewMessage, events: IslandEvents })

/** A directory of the file tree: its subdirectories by name, and the files that sit directly in it. */
interface Folder {
  readonly folders: Map<string, Folder>
  readonly files: Array<FileRow>
}

const emptyFolder = (): Folder => ({ folders: new Map(), files: [] })

/** The tree of one change set, built from the files' paths: `src/lib/app.ts` sits two folders down. */
const folderOf = (files: ReadonlyArray<FileRow>): Folder => {
  const root = emptyFolder()
  for (const file of files) {
    const parts = file.path.split('/')
    let folder = root
    for (const part of parts.slice(0, -1)) {
      const known = folder.folders.get(part)
      if (known !== undefined) {
        folder = known
        continue
      }
      const next = emptyFolder()
      folder.folders.set(part, next)
      folder = next
    }
    folder.files.push(file)
  }
  return root
}

/** The files in the order the tree draws them: each folder's folders first, by name, then its files. */
const treeOrder = (folder: Folder): ReadonlyArray<FileRow> => [
  ...[...folder.folders.entries()].sort(([left], [right]) => left.localeCompare(right)).flatMap(([, child]) => treeOrder(child)),
  ...[...folder.files].sort((left, right) => left.path.localeCompare(right.path)),
]

/** The first unviewed file after `path` in tree order, wrapping; `path` itself when every other file is viewed. */
const nextUnviewed = (files: ReadonlyArray<FileRow>, path: string): string => {
  const ordered = treeOrder(folderOf(files))
  const at = ordered.findIndex(file => file.path === path)
  const after = [...ordered.slice(at + 1), ...ordered.slice(0, Math.max(at, 0))]
  return after.find(file => !file.viewed)?.path ?? path
}

/** The change set with the marks of `paths` set to `viewed`. */
const withViewed = (diff: ThreadDiff, paths: ReadonlyArray<string>, viewed: boolean): ThreadDiff => ({
  ...diff,
  files: diff.files.map(file => (paths.includes(file.path) ? { ...file, viewed } : file)),
})

/** The line a comment on this row anchors on, and the side it names: a deleted line is `old`, anything else `new`. */
const sideOf = (line: LineRow): Side => (line.kind === 'delete' ? 'old' : 'new')

/** The line number a comment on this row carries: the old number for a deleted line, the new one otherwise. */
const numberOf = (line: LineRow): number => (sideOf(line) === 'old' ? (line.oldLine ?? 0) : (line.newLine ?? 0))

/** The line's number on one side, or null when that side has no line here (an added line has no old number). */
const numberOn = (line: LineRow, side: Side): number | null => (side === 'new' ? line.newLine : line.oldLine)

/** The comments of one file that anchor nowhere in its current hunks: they stay readable, under the file they name. */
const strandedComments = (comments: ReadonlyArray<CommentRow>, file: FileRow): ReadonlyArray<CommentRow> =>
  comments.filter(
    comment =>
      comment.path === file.path &&
      !file.hunks.some(hunk => hunk.lines.some(line => (comment.side === 'new' ? line.newLine === comment.startLine : line.oldLine === comment.startLine))),
  )

const commentsOn = (comments: ReadonlyArray<CommentRow>, file: FileRow, line: LineRow): ReadonlyArray<CommentRow> =>
  comments.filter(comment => comment.path === file.path && comment.side === sideOf(line) && comment.startLine === numberOf(line))

/** The words of the line a comment is on, which its quote carries to the agent. */
const lineTextOf = (diff: ThreadDiff | null, editing: Editor): string => {
  const file = diff?.files.find(candidate => candidate.path === editing.file)
  const line = file?.hunks.flatMap(hunk => hunk.lines).find(candidate => numberOn(candidate, editing.side) === editing.line)
  const text = line?.text ?? ''
  return text.trim() === '' ? `${editing.file}:${String(editing.line)}` : text
}

const isEditing = (model: ReviewModel, file: FileRow, line: LineRow): boolean =>
  model.editing !== null && model.editing.file === file.path && model.editing.line === numberOf(line) && model.editing.side === sideOf(line)

/** One comment under its line: who wrote it, and whether it reached the agent yet. */
const commentView = ReviewDef.fragment((h, comment: CommentRow) =>
  h.div
    .attr('data-comment', comment.id)
    .class(styles.comment)
    .children(h.span.class(styles.commentHead).children('Pending'), h.p.class(styles.commentBody).children(comment.comment)),
)

/** The one-line input a clicked line opens: Comment (or Enter) posts it, Escape closes it without a write. */
const editorView = ReviewDef.fragment((h, model: ReviewModel) =>
  h.form
    .attr('data-review-editor', '')
    .class(styles.editor)
    .on('submit', () => ReviewMessage.SubmittedComment())
    .on('keydown', ({ key }) => (key === 'Escape' ? ReviewMessage.ClosedEditor() : undefined), { preventDefault: true })
    .children(
      h.input
        .attr('id', 'review-line-comment')
        .attr('type', 'text')
        .attr('aria-label', 'Comment on this line')
        .attr('autocomplete', 'off')
        .class(styles.input)
        .value(model.draft)
        .on('input', ({ value }) => ReviewMessage.DraftedComment({ body: value })),
      h.div.class(styles.editorActions).children(
        Button(h, { props: { type: 'button', disabled: model.busy || model.draft.trim() === '' }, onPress: ReviewMessage.SubmittedComment() })
          .attr('id', 'review-line-comment-add')
          .class(buttonClasses.primarySm)
          .children('Comment'),
        Button(h, { props: { type: 'button' }, onPress: ReviewMessage.ClosedEditor() })
          .attr('id', 'review-line-comment-cancel')
          .class(buttonClasses.ghostSm)
          .children('Cancel'),
      ),
    ),
)

/** The comment input and the comments of one line, drawn under that line. */
const lineFoot = ReviewDef.fragment((h, model: ReviewModel, file: FileRow, line: LineRow) =>
  h.div
    .class(styles.folder)
    .children(
      isEditing(model, file, line) ? editorView(h, model) : [],
      ...commentsOn(model.comments ?? [], file, line).map(comment => commentView(h, comment)),
    ),
)

/** One line as a control: the number it anchors on, its sign, and its text, clickable to comment on it. */
const lineButton = ReviewDef.fragment((h, model: ReviewModel, file: FileRow, line: LineRow) => {
  const side = sideOf(line)
  const number = numberOf(line)
  return h.button
    .attr('type', 'button')
    .attr('data-line', String(number))
    .attr('data-side', side)
    .attr('data-kind', line.kind)
    .attr('data-editing', String(isEditing(model, file, line)))
    .attr('aria-label', `${side} line ${number} of ${file.path}`)
    .class(isEditing(model, file, line) ? styles.lineOn : lineStyle[line.kind])
    .on('click', () => ReviewMessage.OpenedEditor({ file: file.path, line: number, side }))
    .children(
      h.span.class(styles.gutter).children(String(number)),
      h.span.class(styles.sign).children(sign[line.kind]),
      h.span
        .attr('data-line-text', '')
        .class(styles.text)
        .children(line.text === '' ? ' ' : line.text),
    )
})

/** The other revision's cell of a split row: the same line, read-only (a phone folds it away). */
const asideView = ReviewDef.fragment((h, line: LineRow, side: Side) => {
  const number = numberOn(line, side)
  if (number === null) return h.div.attr('data-aside-empty', side).class(styles.aside).children(h.span.class(styles.empty).children(' '))
  return h.div
    .attr('data-aside', side)
    .class(styles.aside)
    .children(h.span.class(styles.gutter).children(String(number)), h.span.class(styles.text).children(line.text === '' ? ' ' : line.text))
})

/**
 * One row of a hunk: the line alone when unified, the two revisions side by side when split. Both cells are always drawn,
 * the side a line lacks empty (GitHub's split view), so an added line keeps to the new column instead of taking the old.
 */
const rowView = ReviewDef.fragment((h, model: ReviewModel, file: FileRow, line: LineRow) =>
  h.div
    .class(styles.folder)
    .children(
      model.layout === 'unified'
        ? lineButton(h, model, file, line)
        : h.div
            .class(styles.splitRow)
            .children(
              sideOf(line) === 'old' ? lineButton(h, model, file, line) : asideView(h, line, 'old'),
              sideOf(line) === 'new' ? lineButton(h, model, file, line) : asideView(h, line, 'new'),
            ),
      lineFoot(h, model, file, line),
    ),
)

/** One hunk: its header, its rows, and the mark that says which hunk `n` and `N` are on. */
const hunkView = ReviewDef.fragment((h, model: ReviewModel, file: FileRow, hunk: FileRow['hunks'][number], index: number) => {
  const active = index === model.hunk
  return h.div
    .attr('data-hunk', String(index))
    .attr('data-active', String(active))
    .class(active ? styles.hunkOn : styles.hunk)
    .children(h.p.class(active ? styles.hunkHeadOn : styles.hunkHead).children(hunk.header), ...hunk.lines.map(line => rowView(h, model, file, line)))
})

/** A file's path as a reviewer reads it: a rename names both revisions, and only a change of lines carries counts. */
const pathText = (file: FileRow): string => (file.status === 'renamed' && file.oldPath !== null ? `${file.oldPath} → ${file.path}` : file.path)
const countText = (file: FileRow): ReadonlyArray<string> => (file.additions + file.deletions === 0 ? [] : [`+${file.additions} -${file.deletions}`])

/** The line the diff head opens a file at: the first added line of the hunk `n` is on, else where that hunk starts. */
const openLineOf = (file: FileRow, hunk: number): number => {
  const shown = file.hunks[hunk] ?? file.hunks[0]
  if (shown === undefined) return 1
  return shown.lines.find(line => line.kind === 'add')?.newLine ?? Math.max(1, shown.newStart)
}

/**
 * The diff head's open, VS Code's Open File on a diff editor: the file as the workspace holds it, at the hunk `n` is on,
 * through the opener a plugin declares for its path (`PathOpener`, the one a linked path in an answer runs). A deleted
 * file has nothing to open, and nothing is drawn while no plugin opens a path.
 */
const openButton = ReviewDef.fragment((h, model: ReviewModel, file: FileRow) => {
  if (file.status === 'deleted') return []
  const line = openLineOf(file, model.hunk)
  const opening = pagePathOpeners.opening({ path: file.path, line, threadId: model.threadId })
  if (opening === undefined) return []
  return [
    h.button
      .attr('type', 'button')
      .attr('data-review-open', file.path)
      .attr('data-tip', opening.title)
      .attr('aria-label', `${opening.title}: ${file.path}:${String(line)}`)
      .class(buttonClasses.iconSm)
      .on('click', () => ReviewMessage.OpenedFile({ command: opening.command.replace(/^page\./u, ''), input: opening.input }))
      .children(h.span.class(iconMasks.file).attr('aria-hidden', 'true')),
  ]
})

/**
 * The ⋯ after a file's row and its menu: the entries plugins add to a file (`MenuItem` on `file`, VS Code's
 * `scm/resourceState/context`), filled with its path and the thread. Nothing is drawn while no plugin adds one.
 */
const fileMenu = ReviewDef.fragment((h, model: ReviewModel, file: FileRow) => {
  const entries = pageMenuItems.entries({ menu: 'file', facts: { path: file.path, threadId: model.threadId } })
  if (entries.length === 0) return []
  const open = model.menu === file.path
  const trigger = `review-file-menu-${file.fingerprint}`
  // The kit's trigger, as the thread row's ⋯: it places the popup against this button and gives the focus back to it.
  const button = MenuTrigger(h, {
    element: h.button
      .attr('type', 'button')
      .attr('id', trigger)
      .class(styles.fileMore)
      .attr('data-file-menu', file.path)
      .attr('aria-label', `More actions for ${file.path}`),
    props: { open, popupId: 'review-file-menu' },
    onPress: ReviewMessage.ToggledFileMenu({ path: file.path }),
  }).children(h.span.class(iconMasks.dots).attr('aria-hidden', 'true'))
  if (!open) return [button]
  const picked = ({ value }: { readonly value: string }) => {
    const entry = entries.find(each => each.value === value)
    return entry === undefined ? undefined : ReviewMessage.PickedFileEntry(pageMenuItems.runArgs(entry))
  }
  return [
    button,
    Menu(h, {
      key: 'file-menu',
      props: {
        open: true,
        id: 'review-file-menu',
        triggerId: trigger,
        items: entries.map(entry => ({ value: entry.value, label: entry.label })),
        side: 'bottom',
        align: 'end',
      },
      onEmit: {
        Picked: picked,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
        RequestedOpen: () => undefined,
        RequestedClose: () => ReviewMessage.ClosedFileMenu(),
      },
      view: menu =>
        menu.positioner(h.div.class(styles.menuPositioner)).children(
          menu
            .popup(h.div.class(styles.menuPopup))
            .attr('aria-label', `Actions for ${file.path}`)
            .children(
              ...entries.map(entry =>
                menu
                  .item({ element: h.div, value: entry.value })
                  .class(styles.menuEntry)
                  .attr('data-file-menu-item', entry.value)
                  .children(
                    h.span.class(iconMasks[entry.icon !== undefined && isMask(entry.icon) ? entry.icon : 'command']).attr('aria-hidden', 'true'),
                    h.span.class(classes(styles.menuLabel, truncate)).children(entry.label),
                  ),
              ),
            ),
        ),
    }),
  ]
})

/** One file in the tree: its status letter, its path (both, for a rename), its line counts and its binary marker. */
const fileRow = ReviewDef.fragment((h, model: ReviewModel, file: FileRow) =>
  h.li
    .key(file.path)
    .class(classes('group', styles.fileItem))
    .children(
      h.button
        .attr('type', 'button')
        .attr('data-file', file.path)
        .attr('data-selected', String(model.file === file.path))
        .attr('data-binary', String(file.binary))
        .attr('data-viewed', String(file.viewed))
        // The whole path, both revisions of a rename, stays reachable where the row is too narrow to draw it.
        .attr('data-tip', pathText(file))
        .attr('aria-current', model.file === file.path ? 'true' : 'false')
        .class(model.file === file.path ? styles.fileOn : styles.file)
        .on('click', () => ReviewMessage.SelectedFile({ path: file.path }))
        .on(
          'contextmenu',
          () =>
            pageMenuItems.entries({ menu: 'file', facts: { path: file.path, threadId: model.threadId } }).length === 0
              ? undefined
              : ReviewMessage.ToggledFileMenu({ path: file.path }),
          {
            preventDefault: true,
          },
        )
        .children(
          h.span.attr('data-file-status', letter[file.status]).class(classes(styles.letter, letterStyle[file.status])).children(letter[file.status]),
          h.span
            .class(file.viewed ? styles.pathViewed : styles.path)
            .children(
              ...(file.status === 'renamed' && file.oldPath !== null
                ? [h.span.attr('data-file-old', '').class(styles.oldPath).children(`${file.oldPath} → `)]
                : []),
              file.path,
            ),
          ...countText(file).map(counts => h.span.class(styles.counts).children(counts)),
          ...(file.binary ? [h.span.class(styles.binary).children('bin')] : []),
          ...(file.viewed ? [h.span.attr('aria-label', 'viewed').class(styles.viewedMark).children('✓')] : []),
        ),
      ...fileMenu(h, model, file),
    ),
)

/** A folder's list holds the lists of its folders, so its own type is named here: an inferred one would be circular. */
type FolderList = Html.Element<typeof ReviewMessage.Type, never, Html.EventsOf<'ul'>, HTMLUListElement, 'ul'>

/** One level of the tree: its folders (each a nested list) first, then the files that sit in it. */
const folderView = ReviewDef.fragment((h, model: ReviewModel, folder: Folder, prefix: string): FolderList =>
  h.ul.class(prefix === '' ? styles.tree : styles.treeIn).children(
    ...[...folder.folders.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, child]) => {
        const path = prefix === '' ? name : `${prefix}/${name}`
        return h.li
          .key(path)
          .attr('data-dir', path)
          .class(styles.folder)
          .children(h.span.class(styles.folderName).children(`${name}/`), folderView(h, model, child, path))
      }),
    ...[...folder.files].sort((left, right) => left.path.localeCompare(right.path)).map(file => fileRow(h, model, file)),
  ),
)

/**
 * The lane a pane scrolls in, read from the hunks: the nearest ancestor that scrolls vertically. A Reveal moves that one
 * element's `scrollTop` and nothing else, so a key in a docked pane never scrolls the window and the Review pane beside it
 * keeps its own place.
 */
const laneOf = (from: Element): HTMLElement | null => {
  for (let node = from.parentElement; node !== null; node = node.parentElement) {
    if (!(node instanceof HTMLElement)) continue
    const overflowY = getComputedStyle(node).overflowY
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) return node
  }
  return null
}

/** A revealed header keeps this much room from the lane's edge, so a hunk never reads as cut off by the border. */
const revealMargin = 8

/** Brings one hunk's header inside the lane: the smallest scroll that shows it whole, with no motion and no focus move. */
const revealHunk = (element: Element, hunk: number): void => {
  const header = element.querySelector(`[data-hunk="${hunk}"]`)?.firstElementChild
  if (header === null || header === undefined) return
  const lane = laneOf(element)
  if (lane === null) return
  const laneBox = lane.getBoundingClientRect()
  const headerBox = header.getBoundingClientRect()
  // Only the two edges that are out of sight move the lane, so a header already in view leaves it alone.
  const delta =
    headerBox.top < laneBox.top + revealMargin
      ? headerBox.top - laneBox.top - revealMargin
      : headerBox.bottom > laneBox.bottom - revealMargin
        ? headerBox.bottom - laneBox.bottom + revealMargin
        : 0
  if (delta === 0) return
  lane.scrollTop += delta
}

/**
 * Reveals the active hunk once `n`/`N` moved it: a mount follows its args, and the panel's `reveal` counter grows only on
 * a key, so loading the change set, switching files or a comment that reloads it never jumps the reviewer's place. The
 * focus stays where the keydown landed: this reads the layout, it never focuses anything.
 */
export const RevealHunk = Mount.make('ReviewRevealHunk', { args: { hunk: Schema.Int, reveal: Schema.Int } }, (element: Element, args, changes) =>
  Effect.gen(function* () {
    let moved = args.reveal
    yield* Stream.runForEach(changes, next =>
      Effect.sync(() => {
        if (next.reveal <= moved) return
        moved = next.reveal
        revealHunk(element, next.hunk)
      }),
    )
  }).pipe(Effect.as(Component.noop)),
)

/** A changed image as the workspace holds it, with its size; a failed read keeps the file's place and says why. */
const imageView = ReviewDef.fragment((h, model: ReviewModel, file: FileRow) => {
  const image = model.image?.path === file.path ? model.image : null
  if (image !== null && image.error !== '')
    return h.p.attr('data-review-image-note', '').class(classes(styles.folderName, truncate)).children('Image not drawn: ', image.error)
  if (image === null || image.src === '') return h.p.attr('data-review-image-note', '').class(styles.imageMeta).children('Reading the image…')
  return h.figure
    .class(styles.imageFrame)
    .children(
      h.img.attr('data-review-image', file.path).attr('src', image.src).attr('alt', file.path).class(styles.image),
      h.figcaption.attr('data-review-image-size', '').class(styles.imageMeta).children(TextKit.bytes(image.bytes)),
    )
})

/** The diff of the selected file: a unified/split toggle, then its hunks in the order `n` walks them. */
const diffView = ReviewDef.fragment((h, model: ReviewModel, diff: ThreadDiff, file: FileRow) =>
  h.div
    .attr('data-review-diff', file.path)
    .attr('data-layout', model.layout)
    .class(styles.diff)
    .children(
      h.div.class(styles.fileHead).children(
        h.span.class(styles.fileTitle).children(pathText(file)),
        ...countText(file).map(counts => h.span.class(styles.counts).children(counts)),
        ...(file.binary ? [h.span.class(styles.binary).children('bin')] : []),
        ...openButton(h, model, file),
        h.label.class(file.viewed ? styles.viewedOn : styles.viewed).children(
          h.input
            .attr('type', 'checkbox')
            .attr('data-review-viewed', file.path)
            .attr('aria-keyshortcuts', 'v')
            .checked(file.viewed)
            .on('click', () => ReviewMessage.ToggledViewed({ path: file.path })),
          'Viewed',
        ),
        // A phone draws the toggle's absence: one column is the only reading of a diff at 390 px.
        h.div
          .attr('data-review-layout-toggle', '')
          .class(styles.layouts)
          .children(
            Button(h, { props: { type: 'button' }, onPress: ReviewMessage.ToggledLayout({ layout: 'unified' }) })
              .attr('data-review-layout', 'unified')
              .attr('aria-pressed', String(model.layout === 'unified'))
              .class(model.layout === 'unified' ? buttonClasses.secondarySm : buttonClasses.ghostSm)
              .children('Unified'),
            Button(h, { props: { type: 'button' }, onPress: ReviewMessage.ToggledLayout({ layout: 'split' }) })
              .attr('data-review-layout', 'split')
              .attr('aria-pressed', String(model.layout === 'split'))
              .class(model.layout === 'split' ? buttonClasses.secondarySm : buttonClasses.ghostSm)
              .children('Split'),
          ),
      ),
      file.hunks.length === 0 && isDrawnImage(file)
        ? imageView(h, model, file)
        : file.hunks.length === 0
          ? h.p
              .attr('data-review-no-hunks', '')
              .class(classes(styles.folderName, truncate))
              .children(file.binary ? 'Binary file: no line to comment on.' : 'No line change in this file.')
          : h.div
              .attr('data-review-hunks', '')
              .attr('role', 'group')
              .attr('aria-label', 'Diff hunks')
              .attr('tabindex', '0')
              .class(styles.hunks)
              .onMount(RevealHunk({ hunk: model.hunk, reveal: model.reveal }).pipe(Mount.map(() => Component.noop)))
              .children(...file.hunks.map((hunk, index) => hunkView(h, model, file, hunk, index))),
      ...strandedComments(model.comments ?? [], file).map(comment => commentView(h, comment)),
    ),
)

/** The totals of the whole change set, and the base revision the workspace is read against. */
const headerView = ReviewDef.fragment((h, diff: ThreadDiff) => {
  const viewed = diff.files.filter(file => file.viewed).length
  return h.div
    .attr('id', 'review-header')
    .attr('data-review-stats', '')
    .class(styles.header)
    .children(
      h.span.class(styles.totals).children(TextKit.plural({ count: diff.stats.files, one: 'file' })),
      ...(diff.files.length === 0 ? [] : [h.span.attr('data-review-progress', '').class(styles.progress).children(`${viewed}/${diff.files.length} viewed`)]),
      h.span.class(styles.added).children(`+${diff.stats.additions}`),
      h.span.class(styles.removed).children(`-${diff.stats.deletions}`),
      ...(diff.stats.binary === 0 ? [] : [h.span.class(styles.binary).children(`${diff.stats.binary} binary`)]),
      h.span.class(styles.base).children(diff.base === '' ? 'no base' : `base ${diff.base.slice(0, 12)}`),
      ...(diff.truncated ? [h.span.class(styles.binary).children('truncated')] : []),
      ...(diff.repos.length === 0 ? [] : [h.span.class(styles.base).children(`${diff.repos.length} repositories`)]),
    )
})

/** The panel's own keys: `n`/`N` walk the hunks, `v` flips the shown file's Viewed mark. */
const panelKey = (input: { readonly key: string; readonly shift: boolean; readonly shown: string | undefined }) => {
  if (input.key === 'v' && input.shown !== undefined) return ReviewMessage.ToggledViewed({ path: input.shown })
  if (input.key === 'n' || input.key === 'N') return ReviewMessage.MovedHunk({ delta: input.key === 'N' || input.shift ? -1 : 1 })
  return undefined
}

/**
 * The image state for the file about to be shown, and the read it needs: a drawn image already held for that path stays,
 * any other image file starts a read, and a file that is not an image drops what was held.
 */
const imageFor = (input: { readonly threadId: string; readonly diff: ThreadDiff; readonly path: string; readonly held: ReviewModel['image'] }) => {
  const file = input.diff.files.find(known => known.path === input.path)
  if (file === undefined || file.hunks.length > 0 || !isDrawnImage(file)) return { image: null, reads: [] }
  if (input.held?.path === file.path && input.held.src !== '') return { image: input.held, reads: [] }
  return { image: { path: file.path, src: '', bytes: 0, error: '' }, reads: [LoadImage.make({ threadId: input.threadId, path: file.path })] }
}

/** The panel's one line for a state without a diff: no thread, or a workspace the change set cannot be read from. */
const noteView = ReviewDef.fragment((h, id: string, text: string) => h.p.attr('data-review-note', id).class(settingsNote).children(text))

export const ReviewNoDeps = ReviewDef.make({
  init: $ =>
    $.set({
      threadId: '',
      diff: null,
      file: '',
      layout: 'unified',
      hunk: 0,
      reveal: 0,
      editing: null,
      draft: '',
      note: '',
      error: '',
      busy: false,
      image: null,
      menu: '',
      comments: null,
    }).run(LoadThreadDiff.make()),
  update: {
    Loaded: ($, { diff, comments }) => {
      const file = diff.files.some(known => known.path === $.model.file) ? $.model.file : (diff.files[0]?.path ?? '')
      const { image, reads } = imageFor({ threadId: diff.threadId, diff, path: file, held: $.model.image })
      return $.evolve({
        threadId: diff.threadId,
        diff,
        comments: comments === null ? null : [...comments],
        file,
        hunk: 0,
        editing: null,
        draft: '',
        note: '',
        error: '',
        busy: false,
        image,
      }).run(...reads)
    },
    Refused: ($, { hint }) => $.evolve({ diff: null, note: hint, error: '', busy: false }),
    SelectedFile: ($, { path }) => {
      const diff = $.model.diff
      if (diff === null) return $.evolve({ file: path, hunk: 0, editing: null, draft: '' })
      const { image, reads } = imageFor({ threadId: $.model.threadId, diff, path, held: $.model.image })
      return $.evolve({ file: path, hunk: 0, editing: null, draft: '', image }).run(...reads)
    },
    ToggledLayout: ($, { layout }) => $.evolve({ layout }),
    MovedHunk: ($, { delta }) => {
      const count = $.model.diff?.files.find(file => file.path === $.model.file)?.hunks.length ?? 0
      return count === 0 ? $.evolve({}) : $.evolve({ hunk: ((($.model.hunk + delta) % count) + count) % count, reveal: $.model.reveal + 1 })
    },
    // Without the annotations plugin a line has nowhere to keep a comment: no input opens.
    OpenedEditor: ($, { file, line, side }) => ($.model.comments === null ? $.evolve({}) : $.evolve({ editing: { file, line, side }, draft: '', error: '' })),
    ClosedEditor: $ => $.evolve({ editing: null, draft: '' }),
    ToggledFileMenu: ($, { path }) => $.evolve({ menu: $.model.menu === path ? '' : path }),
    ClosedFileMenu: $ => $.evolve({ menu: '' }),
    PickedFileEntry: ($, { command, input }) => $.evolve({ menu: '' }).emit(IslandEvents.RunCommand({ command, input })),
    OpenedFile: ($, { command, input }) => $.evolve({}).emit(IslandEvents.RunCommand({ command, input })),
    DraftedComment: ($, { body }) => $.evolve({ draft: body }),
    SubmittedComment: $ => {
      const editing = $.model.editing
      const body = $.model.draft.trim()
      // Enter and the button both reach this message, and a write already in flight owns the line until it answers.
      if (editing === null || body === '' || $.model.busy) return $.evolve({})
      const text = lineTextOf($.model.diff, editing)
      const comment = Comment.make({ threadId: $.model.threadId, file: editing.file, line: editing.line, side: editing.side, text, body })
      return $.evolve({ busy: true, error: '' }).run(comment)
    },
    Commented: $ => $.evolve({ busy: false, editing: null, draft: '' }).run(LoadThreadDiff.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    ToggledViewed: ($, { path }) => {
      const diff = $.model.diff
      const file = diff?.files.find(known => known.path === path)
      if (diff === null || file === undefined) return $.evolve({})
      const viewed = !file.viewed
      const next = withViewed(diff, [path], viewed)
      const mark = MarkViewed.make({ threadId: $.model.threadId, files: [{ path, fingerprint: file.fingerprint }], viewed })
      if (!viewed || path !== $.model.file) return $.evolve({ diff: next, error: '' }).run(mark)
      // Marking the file shown viewed moves on to the next one left to read, as GitHub collapses it and scrolls on.
      const shown = nextUnviewed(next.files, path)
      if (shown === path) return $.evolve({ diff: next, error: '' }).run(mark)
      const { image, reads } = imageFor({ threadId: $.model.threadId, diff: next, path: shown, held: $.model.image })
      return $.evolve({ diff: next, error: '', file: shown, hunk: 0, editing: null, draft: '', image }).run(mark, ...reads)
    },
    MarkedViewed: $ => $.evolve({}),
    // A read that answers after the reviewer moved to another file is dropped: only the file shown holds an image.
    ImageLoaded: ($, { path, src, bytes }) => ($.model.image?.path === path ? $.evolve({ image: { path, src, bytes, error: '' } }) : $.evolve({})),
    ImageFailed: ($, { path, message }) => ($.model.image?.path === path ? $.evolve({ image: { path, src: '', bytes: 0, error: message } }) : $.evolve({})),
    ViewedFailed: ($, { message, paths, viewed }) => {
      const diff = $.model.diff
      if (diff === null) return $.evolve({ error: message })
      return $.evolve({ error: message, diff: withViewed(diff, paths, viewed) })
    },
  },
  view: (h, model) => {
    const key = { 'data-review-panel': '' }
    const diff = model.diff
    if (diff === null)
      return h.section
        .attrs(key)
        .class(settingsPanel)
        .children(
          model.error !== ''
            ? h.p.attr('data-review-error', '').attr('role', 'alert').class(inlineError).children(model.error)
            : model.note === ''
              ? []
              : noteView(h, 'no-thread', model.note),
        )
    // A thread without a workspace has no change set at all: the panel's empty state, its note saying what would give it
    // one in plain words (a backtick there was drawn raw).
    if (diff.source === 'none')
      return h.section
        .attrs(key)
        .class(panelClasses.page)
        .children(
          PanelParts.empty(h, {
            icon: panelIcons.branch,
            title: 'No workspace yet',
            text: (diff.note ?? 'This thread has no change set yet.').replaceAll('`', ''),
            marker: 'data-review-empty',
          }),
        )
    const shown = diff.files.find(file => file.path === model.file) ?? diff.files[0]
    return (
      h.section
        .attrs(key)
        .attr('aria-busy', String(model.busy))
        // `n` and `N` are the panel's, never the page's: the section takes the keydown of anything focused inside it.
        .on('keydown', ({ key, shift, editable }) => (editable ? undefined : panelKey({ key, shift, shown: shown?.path })), { preventDefault: true })
        .class(classes(settingsPanel, styles.panel))
        .children(
          model.error === ''
            ? h.p.attr('data-review-error', '')
            : h.p.attr('data-review-error', '').attr('role', 'alert').class(inlineError).children(model.error),
          headerView(h, diff),
          h.div
            .attr('data-review-body', '')
            .class(styles.columns)
            .children(
              h.nav
                .attr('data-review-tree', '')
                .attr('aria-label', 'Changed files')
                .class(classes(styles.folder, styles.treeNav))
                .children(folderView(h, model, folderOf(diff.files), '')),
              shown === undefined ? noteView(h, 'no-file', 'No changed file.') : diffView(h, model, diff, shown),
            ),
        )
    )
  },
})

/** What the panel tells the shell: the one upward event an island has. */
export const ReviewEvents = IslandEvents

/** Review on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Review = ReviewNoDeps.pipe(Component.provide([LoadThreadDiff.layer, Comment.layer, MarkViewed.layer, LoadImage.layer], { local: true }))

export default { component: Review, events: ReviewEvents } satisfies IslandModule
