import { agentEvents, isAgentProgress } from '@maocode/agent-loop/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { KernelClient } from '../kernel-client.ts'
import { makeKeptStreams } from '../kept-streams.ts'
import { placeable } from './lazy-bundle.ts'

/**
 * The page's view of `agent.context`: only what the meter and the sheet draw. The contract itself (`@maocode/agent-loop/context`)
 * is imported by the lazy body, so the entry chunk never carries its schemas.
 */
export const Section = Schema.Struct({ section: Schema.String, tokens: Schema.Number, percent: Schema.Number, prefix: Schema.Boolean })
export type Section = typeof Section.Type

export const Report = Schema.Struct({
  /** The highest message seq the prompt includes: of two answers that cross, the higher one is the newer. */
  through: Schema.Number,
  mode: Schema.Literals(['build', 'plan']),
  used: Schema.Number,
  size: Schema.Number,
  percent: Schema.Number,
  compactAt: Schema.Number,
  prefixTokens: Schema.Number,
  cache: Schema.NullOr(Schema.Struct({ calls: Schema.Number, hitPercent: Schema.Number })),
  sections: Schema.Array(Section),
  compaction: Schema.Struct({
    wouldRun: Schema.Boolean,
    pruneResults: Schema.Number,
    pruneTokens: Schema.Number,
    summarizeMessages: Schema.Number,
    summarizeTokens: Schema.Number,
  }),
})
export type Report = typeof Report.Type

export const Model = Schema.Struct({
  threadId: Schema.String,
  open: Schema.Boolean,
  report: Schema.NullOr(Report),
  busy: Schema.Boolean,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Refresh: {},
  Loaded: { report: Report },
  Failed: { message: Schema.String },
  Toggled: {},
  Closed: {},
  SwitchedMode: { mode: Schema.Literals(['build', 'plan']) },
  ApprovedPlan: {},
  Approved: { runId: Schema.NullOr(Schema.String) },
})
export type Message = typeof Message.Type

/** Read again when the thread changes and after every finished turn: that is when the prompt grew. */
/** This tab's stream outlives the tab collection's Subscription restarts (`kept-streams.ts`, plans/17 WB5). */
const liveStreams = makeKeptStreams<Message>({ grace: '5 seconds' })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    context: entry(
      { threadId: Schema.String },
      {
        modelToDependencies: model => ({ threadId: model.threadId }),
        dependenciesToStream: ({ threadId }) =>
          threadId === ''
            ? Stream.empty
            : Stream.concat(
                Stream.make(Message.Refresh()),
                liveStreams.stream(
                  `context:${threadId}`,
                  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, { threadId })))).pipe(
                    Stream.filter(delivery => isAgentProgress(delivery) && delivery.event._tag === 'TurnFinished'),
                    Stream.map(() => Message.Refresh()),
                    Stream.catch(() => Stream.empty),
                  ),
                ),
              ),
      },
    ),
  }))

export interface Inputs {
  /** `header`: the window meter and its breakdown sheet. `composer`: the plan-mode toggle and plan approval above the composer. */
  readonly part: 'header' | 'composer'
}

/**
 * The thread's context: a window meter in the header that opens a breakdown (`agent.context`: sections, cache hit rate,
 * what compaction would drop), and plan mode above the composer (`agent.mode`, `agent.plan.approve`).
 */
export const ThreadContext = placeable(
  Bundle.lazy({ name: 'ThreadContext', Model, Message, init: () => ({ model: threadContextInitial('') }), subscriptions }, () =>
    import('./thread-context-body.ts').then(chunk => chunk.body),
  ),
)

export const threadContextInitial = (threadId: string): Model => ({ threadId, open: false, report: null, busy: false, error: '' })

/** Keeps the meter when the thread did not change (a new run on the same thread). */
export const threadContextFor = (model: Model, threadId: string): Model => (model.threadId === threadId ? model : threadContextInitial(threadId))
