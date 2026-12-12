import { agentEvents, agentInterrupt, agentRun, agentsList, agentSteer } from '@notrecode/agent-loop/contracts'
import { agentContext } from '@notrecode/agent-loop/context'
import { questionsList } from '@notrecode/agent-loop/questions'
import { budgetsStatus } from '@notrecode/budgets/contracts'
import { goalsGet, goalsPause, goalsResume } from '@notrecode/goals/contracts'
import { inboxCounts, inboxList, inboxWatch } from '@notrecode/inbox/contracts'
import { type AnyOperation, defineOperation } from '@notrecode/kernel'
import { modelsList } from '@notrecode/models/contracts'
import type { Projector } from '@notrecode/replay'
import { reviewsList } from '@notrecode/reviews/contracts'
import { runsList, runsWatch } from '@notrecode/runs/contracts'
import { messagesSend, messagesWatch, threadsCreate, threadsList, threadsSearch, threadsWatch } from '@notrecode/threads/contracts'
import { tuiPairOp } from '@notrecode/tui-mcp/contracts'
import { StatusItemText } from '@notrecode/runtime-contracts/status-items'
import { Schema } from 'effect'

/**
 * What a TUI session calls and what a capture may write, in one place: recording (`notre replay record`), the replay
 * player and the fixtures all read these two lists, so a recording is decoded through exactly the contracts that made it
 * and scrubbed by exactly the projector set the player assumes (`@notrecode/replay`).
 */

/**
 * `starters.list` as a capture needs it. The TUI calls that operation by id and depends on no plugin to call it, so the
 * replay player decodes its answers through this narrow mirror of the contract: the rows read only id, title and prompt,
 * exactly as `commands.ts` decodes them. The kernel still owns the real contract at the server boundary.
 */
const startersList = defineOperation({
  id: 'starters.list',
  kind: 'query',
  description: 'The empty thread’s starter tasks, as a replay decodes them.',
  input: Schema.Struct({}),
  output: Schema.Struct({
    project: Schema.NullOr(Schema.String),
    tasks: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, prompt: Schema.String })),
  }),
})

/** `ui.statusItems` as a capture needs it: the TUI reads it by id and imports no UI contracts, as `starters.list`. */
const statusItemsList = defineOperation({
  id: 'ui.statusItems',
  kind: 'query',
  description: 'The status items the status line draws, as a replay decodes them.',
  input: Schema.Struct({}),
  output: Schema.Array(StatusItemText),
})

/** The operations a TUI session calls, for the player to decode recorded answers through. */
export const tuiReplayOperations: ReadonlyArray<AnyOperation> = [
  threadsCreate,
  threadsList,
  threadsSearch,
  threadsWatch,
  messagesSend,
  messagesWatch,
  agentRun,
  agentSteer,
  agentInterrupt,
  agentEvents,
  agentContext,
  agentsList,
  modelsList,
  questionsList,
  runsList,
  runsWatch,
  inboxCounts,
  inboxList,
  inboxWatch,
  budgetsStatus,
  goalsGet,
  goalsPause,
  goalsResume,
  reviewsList,
  // The terminal's own lease: recorded so a replay shows the chip the session had, and answered from the archive.
  tuiPairOp,
  startersList,
  statusItemsList,
]

/**
 * Which payloads a capture may write whole. A field the projector does not name is not redacted into a marker — the call
 * is left unrecorded and the footer says why, because a replay comparing the real input against a marker would diverge.
 */
export const tuiReplayProjectors: ReadonlyArray<Projector> = [
  { operations: ['threads.create'], fields: ['title'] },
  { operations: ['threads.list'], fields: ['limit', 'project', 'includeArchived'] },
  { operations: ['threads.watch'], fields: ['project', 'includeArchived'] },
  { operations: ['messages.send'], fields: ['thread', 'parts'] },
  { operations: ['messages.watch'], fields: ['thread', 'cursor', 'tail'] },
  // The page a bounded open leaves out: the cursor it pages back from, and the page size the view asked for.
  { operations: ['messages.list'], fields: ['thread', 'cursor', 'order', 'limit'] },
  { operations: ['agent.run'], fields: ['threadId', 'wait', 'agent', 'model'] },
  // The TUI's own interrupt: the run it stops and the constant reason it sends, never free text from the session.
  { operations: ['agent.interrupt'], fields: ['runId', 'reason'] },
  { operations: ['agent.events'], fields: ['threadId', 'runId', 'after'] },
  { operations: ['agent.context'], fields: ['threadId', 'agent', 'model'] },
  { operations: ['runs.list'], fields: ['states', 'kind', 'threadId', 'project', 'limit'] },
  { operations: ['runs.watch'], fields: ['runId', 'after', 'threadId'] },
  { operations: ['inbox.counts'], fields: [] },
  { operations: ['inbox.watch'], fields: ['after', 'status'] },
  { operations: ['budgets.status'], fields: ['id', 'thread'] },
  { operations: ['goals.get'], fields: ['id', 'threadId'] },
  { operations: ['goals.pause'], fields: ['id', 'threadId'] },
  { operations: ['goals.resume'], fields: ['id', 'threadId'] },
  { operations: ['reviews.list'], fields: ['status', 'threadId', 'runId', 'limit'] },
  { operations: ['questions.list'], fields: ['status', 'threadId', 'limit'] },
  { operations: ['agents.list'], fields: [] },
  { operations: ['models.list'], fields: [] },
  { operations: ['inbox.list'], fields: ['status', 'kind', 'limit', 'after'] },
  { operations: ['threads.search'], fields: ['query', 'limit'] },
  // A lease input is a tag and an id: the id names the lease the recording held, and carries no payload.
  { operations: ['tui.pair'], fields: ['_tag', 'pairing'] },
  { operations: ['starters.list'], fields: [] },
  { operations: ['ui.statusItems'], fields: [] },
]
