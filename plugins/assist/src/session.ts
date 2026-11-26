import { Clock, Deferred, Duration, Effect, FileSystem, Queue, Ref, Stream } from 'effect'
import { AssistAudit, type AssistAuditEntry, type AssistAuditVerdict } from './audit.ts'
import type { AssistScope } from './scopes.ts'

/**
 * The host's live session: who was let in, what the helper's agent is doing, and what the host decided about it.
 *
 * It is deliberately not a service: `mao get-help` creates one, hands it to the `assist` guard plugin before the kernel
 * boots, and drives it from the terminal (the consent screen, the live log, the `y`/`a`/`n` answers, the stop key). Tests
 * drive the same object, which is why the guard is testable without a relay or a terminal.
 *
 * The session only ever concerns one participant: the paired device's `did:key`. Every other caller — the person at this
 * keyboard, an agent, another installation — passes through untouched. A guard that acted on everyone would be a guard on
 * operations a help session never granted.
 */

/** The helper's device, once it paired and the host compared its code. `code` is the match code both screens showed. */
export interface AssistDevice {
  readonly id: string
  readonly did: string
  readonly name: string
  readonly code: string
}

/** `idle` (nothing started) → `awaiting-consent` (paired, code not compared) → `live`, or `ended`. */
export type AssistStatus = 'idle' | 'awaiting-consent' | 'live' | 'ended'

export interface AssistSessionState {
  readonly status: AssistStatus
  readonly device: AssistDevice | null
  readonly scope: AssistScope
  /** The host answered `a` once: the rest of this session's changes run without asking. */
  readonly trustSession: boolean
  /** Why the session ended: `stopped`, `refused`, `expired`. */
  readonly endedBecause: string | null
}

/** The host's answer to one changing call: run it, run it and stop asking this session, or refuse it. */
export type AssistAnswer = 'yes' | 'always' | 'no'

/** A call waiting for the host. The terminal shows it; `decide` settles it. */
export interface AssistPrompt {
  readonly id: number
  readonly operation: string
  /** A bounded preview of the call (`command=pnpm test`, `path=src/main.ts`), or its caller when nothing is safe to print. */
  readonly summary: string
}

/** What the host's terminal follows while the session lives. */
export type AssistEvent =
  | { readonly _tag: 'Call'; readonly line: string; readonly entry: AssistAuditEntry }
  | { readonly _tag: 'Prompt'; readonly prompt: AssistPrompt }
  | { readonly _tag: 'Changed'; readonly state: AssistSessionState }

export interface AssistSessionOptions {
  readonly scope: AssistScope
  /** Start in "always this session" (`mao get-help --trust-session`). */
  readonly trustSession?: boolean | undefined
  /** The JSONL audit file; omitted keeps the live log only. */
  readonly auditPath?: string | undefined
  /** How long the host has to answer one changing call. Default 120 s. */
  readonly approvalTimeout?: Duration.Input | undefined
}

export interface AssistCall {
  readonly operation: string
  readonly caller: string
  readonly summary: string
}

export interface AssistSessionShape {
  readonly state: Effect.Effect<AssistSessionState>
  /** Everything the terminal shows: calls, prompts, state changes. */
  readonly events: Queue.Queue<AssistEvent>
  /** The helper paired; nothing it calls runs until the host compares its code and admits it. */
  readonly awaitConsent: (device: AssistDevice) => Effect.Effect<void>
  /** The host admitted it: reads run (logged), changes ask. */
  readonly open: (device: AssistDevice) => Effect.Effect<void>
  readonly end: (reason: string) => Effect.Effect<void>
  /** Records one call in the live log and the audit file. Never fails: a session outlives a bad log line. */
  readonly record: (entry: {
    readonly operation: string
    readonly caller: string
    readonly verdict: AssistAuditVerdict
    readonly detail?: string | undefined
  }) => Effect.Effect<void>
  /** Parks a changing call until the host answers it, or the approval timeout refuses it. */
  readonly ask: (call: AssistCall) => Effect.Effect<AssistAnswer>
  /** The host's answer to the prompt the terminal printed: `true` when something was waiting. */
  readonly decide: (prompt: AssistPrompt, answer: AssistAnswer) => Effect.Effect<boolean>
}

const defaultApprovalTimeout = Duration.seconds(120)

/**
 * Creates the session object. Requires no service: every effect it runs (`record`, `ask`) reads what it needs from the
 * caller's context, so it can be built before the kernel boots and handed to the guard plugin.
 */
export const makeAssistSession = (options: AssistSessionOptions) =>
  Effect.gen(function* () {
    // Captured once, at creation: the guard runs inside the kernel, where no FileSystem is provided, and appending a
    // session's log line must not depend on what the kernel's context happens to carry.
    const fs = yield* FileSystem.FileSystem
    const initial: AssistSessionState = {
      status: 'idle',
      device: null,
      scope: options.scope,
      trustSession: options.trustSession === true,
      endedBecause: null,
    }
    const state = yield* Ref.make(initial)
    const events = yield* Queue.unbounded<AssistEvent>()
    const pending = yield* Ref.make(new Map<number, Deferred.Deferred<AssistAnswer>>())
    const nextPrompt = yield* Ref.make(0)
    const approvalTimeout = options.approvalTimeout ?? defaultApprovalTimeout

    const changed = (next: AssistSessionState) => Effect.andThen(Ref.set(state, next), Queue.offer(events, { _tag: 'Changed', state: next }))

    const record: AssistSessionShape['record'] = entry =>
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis
        // Build the entry field by field: `detail` is omitted, never set to undefined, so the JSONL line stays stable.
        const full: AssistAuditEntry =
          entry.detail === undefined
            ? { at, caller: entry.caller, operation: entry.operation, verdict: entry.verdict }
            : { at, caller: entry.caller, operation: entry.operation, verdict: entry.verdict, detail: entry.detail }
        if (options.auditPath !== undefined) yield* AssistAudit.append(options.auditPath, full).pipe(Effect.provideService(FileSystem.FileSystem, fs))
        yield* Queue.offer(events, { _tag: 'Call', line: AssistAudit.line(full), entry: full })
      })

    const withDevice = (device: AssistDevice, next: Partial<AssistSessionState>) =>
      Effect.flatMap(Ref.get(state), current => changed({ ...current, ...next, device }))

    const ask: AssistSessionShape['ask'] = call =>
      Effect.gen(function* () {
        const current = yield* Ref.get(state)
        if (current.trustSession) return 'yes' as const
        const id = yield* Ref.updateAndGet(nextPrompt, value => value + 1)
        const reply = yield* Deferred.make<AssistAnswer>()
        yield* Ref.update(pending, map => new Map(map).set(id, reply))
        const prompt: AssistPrompt = { id, operation: call.operation, summary: call.summary }
        yield* Queue.offer(events, { _tag: 'Prompt', prompt })
        return yield* Deferred.await(reply).pipe(
          Effect.timeoutOption(approvalTimeout),
          Effect.map(answer => (answer._tag === 'None' ? ('no' as const) : answer.value)),
          Effect.onExit(() =>
            Ref.update(pending, map => {
              map.delete(id)
              return map
            }),
          ),
        )
      })

    const decide: AssistSessionShape['decide'] = (prompt, answer) =>
      Effect.gen(function* () {
        const waiting = (yield* Ref.get(pending)).get(prompt.id)
        if (waiting === undefined) return false
        if (answer === 'always') yield* Effect.flatMap(Ref.get(state), current => changed({ ...current, trustSession: true }))
        yield* Deferred.succeed(waiting, answer)
        return true
      })

    const session: AssistSessionShape = {
      state: Ref.get(state),
      events,
      awaitConsent: device => withDevice(device, { status: 'awaiting-consent', endedBecause: null }),
      open: device => withDevice(device, { status: 'live', endedBecause: null }),
      end: reason =>
        Effect.gen(function* () {
          const current = yield* Ref.get(state)
          // A pending prompt outlives nobody: a stopped session refuses what it was asked.
          yield* Effect.forEach([...(yield* Ref.get(pending)).values()], reply => Deferred.succeed(reply, 'no' as const), { discard: true })
          yield* Ref.set(pending, new Map())
          yield* changed({ ...current, status: 'ended', endedBecause: reason })
        }),
      record,
      ask,
      decide,
    }
    return session
  })

/** What the terminal prints for a call, for a consumer that does not read the queue directly. */
export const liveLog = (session: AssistSessionShape): Stream.Stream<AssistEvent> => Stream.fromQueue(session.events)
