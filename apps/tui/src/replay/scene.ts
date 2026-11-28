import { agentEvents, agentInterrupt, agentRun, agentsList, agentSteer } from '@maocode/agent-loop/contracts'
import { agentContext } from '@maocode/agent-loop/context'
import { questionsList } from '@maocode/agent-loop/questions'
import { budgetsStatus } from '@maocode/budgets/contracts'
import { goalsGet } from '@maocode/goals/contracts'
import { inboxCounts, inboxList, inboxWatch } from '@maocode/inbox/contracts'
import type { AnyOperation } from '@maocode/kernel'
import { modelsList } from '@maocode/models/contracts'
import type { Projector } from '@maocode/replay'
import { reviewsList } from '@maocode/reviews/contracts'
import { runsList, runsWatch } from '@maocode/runs/contracts'
import { messagesSend, messagesWatch, threadsCreate, threadsList, threadsSearch, threadsWatch } from '@maocode/threads/contracts'
import { tuiPairOp } from '@maocode/tui-mcp/contracts'

/**
 * What a TUI session calls and what a capture may write, in one place: recording (`mao replay record`), the replay
 * player and the fixtures all read these two lists, so a recording is decoded through exactly the contracts that made it
 * and scrubbed by exactly the projector set the player assumes (`@maocode/replay`).
 */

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
  reviewsList,
  // The terminal's own lease: recorded so a replay shows the chip the session had, and answered from the archive.
  tuiPairOp,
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
  { operations: ['messages.watch'], fields: ['thread', 'cursor'] },
  { operations: ['agent.run'], fields: ['threadId', 'wait', 'agent', 'model'] },
  { operations: ['agent.events'], fields: ['threadId', 'runId', 'after'] },
  { operations: ['agent.context'], fields: ['threadId', 'agent', 'model'] },
  { operations: ['runs.list'], fields: ['states', 'kind', 'threadId', 'project', 'limit'] },
  { operations: ['runs.watch'], fields: ['runId', 'after', 'threadId'] },
  { operations: ['inbox.counts'], fields: [] },
  { operations: ['inbox.watch'], fields: ['after', 'status'] },
  { operations: ['budgets.status'], fields: ['id', 'thread'] },
  { operations: ['goals.get'], fields: ['id', 'threadId'] },
  { operations: ['reviews.list'], fields: ['status', 'threadId', 'runId', 'limit'] },
  { operations: ['questions.list'], fields: ['status', 'threadId', 'limit'] },
  { operations: ['agents.list'], fields: [] },
  { operations: ['models.list'], fields: [] },
  { operations: ['inbox.list'], fields: ['status', 'kind', 'limit', 'after'] },
  { operations: ['threads.search'], fields: ['query', 'limit'] },
  // A lease input is a tag and an id: the id names the lease the recording held, and carries no payload.
  { operations: ['tui.pair'], fields: ['_tag', 'pairing'] },
]
