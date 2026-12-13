import { Kernel } from '@notrecode/kernel/kernel-service'
import { memoryDigest } from '@notrecode/memory/contracts'
import { Effect } from 'effect'
import { registered } from './registry.ts'

export interface MemoryPrompt {
  readonly text: string
  readonly notes: number
  readonly bytes: number
  readonly truncated: boolean
}

/**
 * The bounded memory block for a prompt, or `undefined` when the memory plugin is not loaded or nothing is in scope.
 * `role` adds that role's own notes (a preset with `memory: 'own'` passes its id); without it no role note is included.
 * A failing digest never fails the turn: memory is optional context, so the call is logged and the prompt continues.
 */
export const memoryForPrompt = (input: {
  readonly threadId: string
  readonly project?: string | undefined
  /** A preset id whose `role:<id>` notes belong in this prompt; absent for a shared preset. */
  readonly role?: string | undefined
  readonly maxBytes: number
}) =>
  Effect.gen(function* () {
    if (!(yield* registered(memoryDigest.id))) return undefined
    const kernel = yield* Kernel
    const base =
      input.project === undefined
        ? { thread: input.threadId, maxBytes: input.maxBytes }
        : { thread: input.threadId, maxBytes: input.maxBytes, project: input.project }
    const request = input.role === undefined ? base : { ...base, role: input.role }
    const digest = yield* kernel
      .invoke(memoryDigest, request)
      .pipe(Effect.catch(error => Effect.logWarning('memory digest could not be built; continuing without it', error).pipe(Effect.as(undefined))))

    if (digest === undefined || digest.text.length === 0) return undefined
    return { text: digest.text, notes: digest.notes, bytes: digest.bytes, truncated: digest.truncated } satisfies MemoryPrompt
  })
