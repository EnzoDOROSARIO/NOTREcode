/**
 * The composer's field as its other modules find and use it, apart from the editor's own code (`composer-editor.ts`),
 * so a module that only reads the draft loads no DOM class.
 */
import { composerEditorTag } from '@notrecode/web-plugin/composer'
import type { ComposerEditor } from './composer-editor.ts'

/** The editor's element name, and the event every edit sends after its `input` (its `detail` the draft): one pair the
 * page's composer and every plugin's lent one (`@notrecode/web-plugin/composer`) share. */
export { composerDrafted, composerEditorTag } from '@notrecode/web-plugin/composer'

/** The event ↑, ↓ or Escape sends when it walks the recall (`composer-recall.ts`), its `detail` the step. */
export const composerRecalled = 'draft-recall'

/**
 * A draft's field as the draft's other readers use it (the drafts store, the shared draft, the other people's carets):
 * a textarea, or this editor, which answers the same calls in the same text offsets.
 */
export type DraftField = HTMLElement & {
  value: string
  readonly selectionStart: number
  readonly selectionEnd: number
  readonly selectionDirection: 'forward' | 'backward' | 'none' | null
  setSelectionRange: (start: number, end: number, direction?: 'forward' | 'backward' | 'none') => void
  readOnly: boolean
  /** Where the caret would be drawn at an offset, when the field measures it itself (the composer's editor does). */
  caretRect?: (index: number) => DOMRect
}

const isEditor = (node: Element | null): node is ComposerEditor => node !== null && node.localName === composerEditorTag && 'caretRect' in node

/** The composer's field in `root`, once its element is defined. */
export const composerFieldIn = (root: ParentNode): ComposerEditor | null => {
  const found = root.querySelector(composerEditorTag)
  return isEditor(found) ? found : null
}

/** Asks a composer reference's card to open, pinned: dispatched on the reference's node, bubbling to the field. */
export const mentionOpen = 'mention-open'
/** Asks a composer reference's card to close. */
export const mentionClose = 'mention-close'
