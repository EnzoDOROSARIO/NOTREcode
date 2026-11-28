import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of the sidebar's thread list: an empty Model and three messages, because the rows are an Effect UI
 * island that reads its own page, search and unread rows (`thread-list-component.ts`). Only the shell's own facts —
 * the thread it shows, the threads other panels hold open — come in, through `effect-ui/shell-channel.ts`.
 */
export const Model = Schema.Struct({})
export type Model = typeof Model.Type

/** What the island tells the shell: a row was picked, a new thread was asked for, or a thread was archived. */
export const Message = defineMessageUnion({
  /** `newTab`: open beside the current thread (middle click, Ctrl/⌘+Enter) instead of in its panel. */
  Selected: { threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean },
  StartedNew: {},
  Archived: { threadId: Schema.String },
})
export type Message = typeof Message.Type

/** What the thread list tells the shell: the thread the user picked, or that they want a new one. */
export const SelectedThread = Schema.TaggedStruct('SelectedThread', { threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean })
export const StartedThread = Schema.TaggedStruct('StartedThread', {})
/** The archived thread's tab closes: an archived thread is read-only, so an open tab would only offer dead actions. */
export const ArchivedThread = Schema.TaggedStruct('ArchivedThread', { threadId: Schema.String })
export const ThreadListOut = Schema.Union([SelectedThread, StartedThread, ArchivedThread])
export type ThreadListOut = typeof ThreadListOut.Type

/** What the shell hands the list: the thread the main column shows, and the threads open in any panel. */
export interface Inputs {
  /** The thread the main column shows, so its row reads as current. */
  readonly activeId: string
  /** Threads open in any panel: their rows never wear an unread badge. */
  readonly openIds: ReadonlyArray<string>
}

let loadThreadList: () => void = () => undefined

/** Empty until the list's body loads (the first draw asks for it), so the page's entry chunk stays under its budget. */
const listLoading = defineView<Model, Message, Inputs>((_model, _inputs, h) => {
  loadThreadList()
  return h.div([h.Id('thread-list'), h.DataAttribute('busy', '')], [])
})

/**
 * The thread list as a UI contribution: the shell draws its host, and the island's chunk loads on that first draw
 * (`thread-list-body.ts` then `thread-list-component.ts`), never at boot.
 */
const threadList = Bundle.lazy(
  {
    name: 'ThreadList',
    Model,
    Message,
    init: () => ({ model: {}, commands: [] }),
    while: listLoading,
  },
  () => import('./thread-list-body.ts').then(chunk => chunk.body),
)

/** The thread list's live rows: the shell draws it in a panel, and its body loads on that first draw. */
export const ThreadList = placeable(threadList)

loadThreadList = threadList.load
