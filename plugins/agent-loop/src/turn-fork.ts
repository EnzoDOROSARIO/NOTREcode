import { Kernel } from '@notrecode/kernel/kernel-service'
import type { JournaledStep } from '@notrecode/runs/contracts'
import { threadsFork } from '@notrecode/threads/contracts'
import { Effect, Option, Schema } from 'effect'
import type { TurnInput } from './turn.ts'

const ModelStepSeqs = Schema.Struct({ value: Schema.Struct({ promptThrough: Schema.Int, messageSeq: Schema.NullOr(Schema.Int) }) })
const PostedSeq = Schema.Struct({ value: Schema.Int })
const decodeModelStep = Schema.decodeUnknownOption(ModelStepSeqs)
const decodePosted = Schema.decodeUnknownOption(PostedSeq)

/** The steps that post a message and journal its seq. */
const posts = /^step:\d+:(results|limit|stop-feedback)$/
const modelStep = /^step:\d+:model$/

/** The last thread seq a kept step saw or wrote: the fork point of the branch's thread. */
const seqOf = (step: JournaledStep): number => {
  if (modelStep.test(step.name))
    return Option.match(decodeModelStep(step.result), { onNone: () => 0, onSome: seqs => Math.max(seqs.value.promptThrough, seqs.value.messageSeq ?? 0) })
  if (posts.test(step.name)) return Option.match(decodePosted(step.result), { onNone: () => 0, onSome: posted => posted.value })
  return 0
}

/**
 * `runs.fork` of an agent turn: the branch works in a fork of the thread holding the messages the kept steps saw and
 * wrote (seqs are kept, so their journaled results stay true), so the live part never posts into the original thread.
 * Keeping no step forks at the thread as the turn's first model call saw it.
 */
export const forkTurn = (context: { readonly input: TurnInput; readonly kept: ReadonlyArray<JournaledStep>; readonly journal: ReadonlyArray<JournaledStep> }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const kept = Math.max(0, ...context.kept.map(seqOf))
    const first = context.journal.find(step => modelStep.test(step.name))
    const atSeq = kept > 0 ? kept : first === undefined ? undefined : seqOf(first)
    const thread = yield* kernel.invoke(
      threadsFork,
      atSeq === undefined || atSeq === 0 ? { threadId: context.input.threadId } : { threadId: context.input.threadId, atSeq },
    )

    return { input: { ...context.input, threadId: thread.id }, threadId: thread.id }
  }).pipe(Effect.withSpan('agent turn fork', { attributes: { threadId: context.input.threadId, kept: context.kept.length } }))
