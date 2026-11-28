import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { Kernel, withInvocation } from '@maocode/kernel'
import { agent } from '@maocode/kernel-test/invocation'
import { toolsList } from '@maocode/mcp/contracts'
import type { ModelRequest } from '@maocode/models/contracts'
import { runsGet, runsSignal } from '@maocode/runs'
import { messagesList, messagesSend } from '@maocode/threads/contracts'
import { Effect, type Scope } from 'effect'
import {
  reviewCommentsPartKind,
  reviewPartKind,
  reviewsAccept,
  reviewsComment,
  reviewsGet,
  reviewsList,
  reviewsReject,
  reviewsRequestChanges,
} from '../src/index.ts'
import { lastUserText, messagesOf, scratch, session, startThread, untilState } from './harness.ts'

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)))

const asAgent = (threadId: string) => withInvocation(agent('agent:default', { scope: { thread: threadId }, correlationId: 'self-review' }))

const pendingReview = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const [summary] = yield* kernel.invoke(reviewsList, { threadId, status: 'pending' })
    if (summary === undefined) return yield* Effect.die('no pending review')
    return yield* kernel.invoke(reviewsGet, { reviewId: summary.id })
  })

describe('review gates', () => {
  live('a gated turn is held in review, not completed; a forged wake or an agent cannot release it; accept completes it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          reviews: { mode: 'human' },
          turns: [
            { toolCalls: [{ name: 'fs_write', params: { path: 'new.txt', content: 'hello\n' } }] },
            { toolCalls: [{ name: 'shell_run', params: { command: ': vitest run' } }] },
            { text: ['wrote new.txt and ran the tests'] },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('create new.txt')
          const held = yield* kernel.invoke(agentRun, { threadId, wait: true })
          assert.strictEqual(held.state, 'waiting', 'the run is held, not completed')
          yield* untilState(held.runId, 'waiting')

          const review = yield* pendingReview(threadId)
          assert.strictEqual(review.runId, held.runId)
          assert.deepStrictEqual(
            review.changes.files.map(file => file.path),
            ['new.txt'],
          )
          assert.strictEqual(review.changes.source, 'tool-calls')
          assert.strictEqual(review.summary, 'wrote new.txt and ran the tests')
          assert.deepStrictEqual(
            review.commands.map(command => [command.command, command.isTest]),
            [[': vitest run', true]],
          )

          // A wake without a decision (any caller can signal the event) finds the review open and keeps waiting.
          yield* kernel.invoke(runsSignal, { event: `review:${review.id}`, runId: held.runId })
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: held.runId })).state, 'waiting')

          const denied = yield* Effect.flip(kernel.invoke(reviewsAccept, { reviewId: review.id }).pipe(asAgent(threadId)))
          assert.strictEqual(denied._tag, 'OperationDenied')

          const accepted = yield* kernel.invoke(reviewsAccept, { reviewId: review.id, integrate: true })
          assert.strictEqual(accepted.status, 'accepted')
          assert.strictEqual(accepted.decidedBy, 'local')
          assert.include(accepted.integration?.note ?? '', 'workspace-jj is not loaded')
          yield* untilState(held.runId, 'completed')

          const closed = yield* Effect.flip(kernel.invoke(reviewsReject, { reviewId: review.id }))
          assert.strictEqual(closed._tag, 'ReviewClosed')
          const cards = (yield* messagesOf(threadId)).flatMap(message =>
            message.parts.filter(part => part._tag === 'Extension' && part.kind === reviewPartKind),
          )
          assert.lengthOf(cards, 1, 'the timeline gets one review card')
        }),
      )
    }),
  )

  live('with the gate off (the default) the turn completes as before', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('hi')
          const run = yield* kernel.invoke(agentRun, { threadId, wait: true })
          assert.strictEqual(run.state, 'completed')
          assert.lengthOf(yield* kernel.invoke(reviewsList, { threadId }), 0)
          // One exposeTools declaration: the same entries reach agents (tools.search catalog) and MCP clients.
          const tools = (yield* kernel.invoke(toolsList, {})).tools.map(tool => tool.operation)
          assert.includeMembers(tools, ['reviews.list', 'reviews.accept', 'reviews.comment', 'reviews.submit', 'envelopes.create', 'envelopes.revoke'])
          assert.notInclude(tools, 'envelopes.invoke', 'the internal seam stays internal')
        }),
      )
    }),
  )

  live('request changes posts the text and the line comments; the turn continues with them and lands in a new review; reject ends it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const after: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          reviews: { agents: { default: 'human' } },
          turns: [
            { toolCalls: [{ name: 'fs_write', params: { path: 'a.txt', content: 'one\ntwo\n' } }] },
            { text: ['v1'] },
            request => {
              after.push(request)
              return { text: ['v2'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('write a.txt')
          const held = yield* kernel.invoke(agentRun, { threadId, wait: true })
          yield* untilState(held.runId, 'waiting')
          const first = yield* pendingReview(threadId)

          const offDiff = yield* Effect.flip(kernel.invoke(reviewsComment, { reviewId: first.id, file: 'other.txt', line: 1, body: 'x' }))
          assert.strictEqual(offDiff._tag, 'ReviewInvalid', 'a comment needs a file of the reviewed changes')
          const empty = yield* Effect.flip(kernel.invoke(reviewsRequestChanges, { reviewId: first.id }))
          assert.strictEqual(empty._tag, 'ReviewInvalid', 'a request needs text or a comment')

          yield* kernel.invoke(reviewsComment, { reviewId: first.id, file: 'a.txt', line: 2, body: 'say TWO' })
          const requested = yield* kernel.invoke(reviewsRequestChanges, { reviewId: first.id, text: 'use uppercase' })
          assert.strictEqual(requested.status, 'changes-requested')
          assert.isTrue(requested.comments.every(comment => comment.delivered))

          const prompt = lastUserText(after[0] ?? { model: '', messages: [] })
          assert.include(prompt, 'use uppercase')
          assert.include(prompt, 'a.txt:2: say TWO', 'the line comment reached the agent with the request')

          const reviews = yield* kernel.invoke(reviewsList, { runId: held.runId })
          assert.deepStrictEqual(
            reviews.map(review => [review.round, review.status]),
            [
              [2, 'pending'],
              [1, 'changes-requested'],
            ],
          )
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: held.runId })).state, 'waiting', 'the second round holds it again')

          const second = yield* pendingReview(threadId)
          const rejected = yield* kernel.invoke(reviewsReject, { reviewId: second.id, reason: 'wrong approach' })
          assert.strictEqual(rejected.note, 'wrong approach')
          yield* untilState(held.runId, 'completed')
          const detail = yield* kernel.invoke(runsGet, { runId: held.runId })
          assert.deepInclude(detail.output, { stopReason: 'rejected' })
        }),
      )
    }),
  )

  live('a line comment rides the next message a person sends to the thread', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          reviews: { mode: 'human' },
          turns: [{ toolCalls: [{ name: 'fs_write', params: { path: 'b.txt', content: 'x\n' } }] }, { text: ['done'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('write b.txt')
          const held = yield* kernel.invoke(agentRun, { threadId, wait: true })
          yield* untilState(held.runId, 'waiting')
          const review = yield* pendingReview(threadId)
          yield* kernel.invoke(reviewsComment, { reviewId: review.id, file: 'b.txt', line: 1, body: 'needs a header' })

          const sent = yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'also update the docs' }] })
          assert.isTrue(sent.parts.some(part => part._tag === 'Extension' && part.kind === reviewCommentsPartKind))
          assert.isTrue(sent.parts.some(part => part._tag === 'Text' && part.text.includes('b.txt:1: needs a header')))
          const updated = yield* kernel.invoke(reviewsGet, { reviewId: review.id })
          assert.isTrue(
            updated.comments.every(comment => comment.delivered),
            'delivered once',
          )

          const again = yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'thanks' }] })
          assert.lengthOf(again.parts, 1, 'a delivered comment is not sent twice')
          const page = yield* kernel.invoke(messagesList, { thread: threadId, limit: 500 })
          assert.isAtLeast(page.messages.length, 3)
        }),
      )
    }),
  )

  live('a reviewer agent with a hallucinated quote is refused; its verified verdict decides the review', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const reviewIdOf = (request: ModelRequest) => /reviewId "([^"]+)"/.exec(lastUserText(request))?.[1] ?? 'missing'
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          reviews: { mode: 'agent' },
          agentLoop: { agents: [{ id: 'reviewer', model: 'scripted/default', tools: ['reviews.submit', 'fs.read'], systemPrompt: 'Review.' }] },
          turns: [
            { toolCalls: [{ name: 'fs_write', params: { path: 'c.txt', content: 'alpha beta\n' } }] },
            { text: ['wrote c.txt'] },
            request => ({
              toolCalls: [
                {
                  name: 'reviews_submit',
                  params: {
                    reviewId: reviewIdOf(request),
                    decision: 'accept',
                    summary: 'fine',
                    comments: [{ file: 'c.txt', line: 1, quote: 'gamma', body: 'typo' }],
                  },
                },
              ],
            }),
            request => ({
              toolCalls: [
                {
                  name: 'reviews_submit',
                  params: {
                    reviewId: reviewIdOf(request),
                    decision: 'accept',
                    summary: 'fine',
                    comments: [{ file: 'c.txt', line: 1, quote: 'alpha beta', body: 'nice' }],
                  },
                },
              ],
            }),
            { text: ['submitted'] },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('write c.txt')
          const held = yield* kernel.invoke(agentRun, { threadId, wait: true })
          assert.strictEqual(held.state, 'waiting')
          yield* untilState(held.runId, 'completed')

          const [summary] = yield* kernel.invoke(reviewsList, { threadId })
          const review = yield* kernel.invoke(reviewsGet, { reviewId: summary?.id ?? '' })
          assert.strictEqual(review.status, 'accepted')
          assert.strictEqual(review.agentVerdict?.by, 'agent:reviewer')
          assert.deepStrictEqual(
            review.comments.map(comment => comment.quote),
            ['alpha beta'],
            'only the verified quote was recorded',
          )
          const reviewerThread = review.reviewer?.threadId ?? ''
          const refused = (yield* messagesOf(reviewerThread)).flatMap(message =>
            message.parts.flatMap(part => (part._tag === 'ToolResult' && part.isError ? [JSON.stringify(part.output)] : [])),
          )
          assert.lengthOf(refused, 1)
          assert.include(refused[0] ?? '', 'QuoteNotFound')
          assert.include(refused[0] ?? '', 'gamma')
        }),
      )
    }),
  )
})
