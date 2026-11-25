import { ThreadDiff, ThreadTree } from '@maocode/threads/contracts'
import { Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { css } from '../design/css.ts'
import { icon } from '../icons.ts'
import { placeable } from './lazy-bundle.ts'
import { ButtonStyles } from '../ui/button.ts'
import { scopedId } from '../id-scope.ts'

export const HandoffMode = Schema.Literals(['summarize', 'continue'])

export const Model = Schema.Struct({
  open: Schema.Boolean,
  /** The thread the sheet was opened for; a different open thread closes it. */
  threadId: Schema.String,
  tree: Schema.NullOr(ThreadTree),
  diff: Schema.NullOr(ThreadDiff),
  agents: Schema.Array(Schema.String),
  agent: Schema.String,
  mode: HandoffMode,
  busy: Schema.Boolean,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Toggled: { threadId: Schema.String },
  Closed: {},
  Loaded: { tree: ThreadTree, agents: Schema.Array(Schema.String) },
  Failed: { message: Schema.String },
  Compared: { otherId: Schema.String },
  DiffLoaded: { diff: ThreadDiff },
  ClosedDiff: {},
  Forked: {},
  ChoseAgent: { agent: Schema.String },
  ChoseMode: { mode: HandoffMode },
  HandedOff: {},
  Opened: { threadId: Schema.String, title: Schema.String, runId: Schema.NullOr(Schema.String) },
})
export type Message = typeof Message.Type

export interface Inputs {
  /** The open thread; the button only shows once a thread exists. */
  readonly threadId: string
}

const IconStyle = ButtonStyles.icon
const buttonClass = css.class({ width: '30px', minWidth: '30px', height: '30px', minHeight: '30px', padding: 0 })

/** The header button: drawn before the body chunk loads too, so its first click is what loads it. */
export const branchesButton = (model: Model, threadId: string, h: HtmlBuilder<Message>): Html =>
  Button.view(
    {
      label: 'Branches',
      icon: icon('branch', h),
      style: IconStyle,
      onClick: Message.Toggled({ threadId }),
      attributes: {
        button: [
          h.Id(scopedId('open-branches')),
          h.Class(buttonClass),
          h.Title('Branches and handoff'),
          h.AriaExpanded(model.open && model.threadId === threadId),
          h.AriaHasPopup('dialog'),
          h.AriaControls(scopedId('branches-sheet')),
        ],
      },
    },
    h,
  )

export const threadBranchesInitial: Model = {
  open: false,
  threadId: '',
  tree: null,
  diff: null,
  agents: [],
  agent: '',
  mode: 'summarize',
  busy: false,
  error: '',
}

/**
 * The thread's branches (G5/G16): a header button opening a sheet with the lineage tree (`threads.tree`: forks, imports,
 * subagents, handoffs), a compare view of a branch against this thread (`threads.diff`), "Branch from here"
 * (`threads.fork`) and a handoff to another agent or runtime (`threads.handoff`). Its code loads on first open.
 */
export const ThreadBranches = placeable(
  Bundle.lazy(
    {
      name: 'ThreadBranches',
      Model,
      Message,
      init: () => ({ model: threadBranchesInitial }),
      while: defineView<Model, Message, Inputs>((model, inputs, h) => (inputs.threadId === '' ? h.span([], []) : branchesButton(model, inputs.threadId, h))),
    },
    () => import('./thread-branches-body.ts').then(chunk => chunk.body),
  ),
)
