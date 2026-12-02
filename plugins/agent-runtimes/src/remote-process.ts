import { Kernel, type WireError } from '@maocode/kernel'
import { makeOscScanner } from '@maocode/inbox/osc'
import { Cause, Effect, Exit, Fiber, Option, Ref, Schema, Stream } from 'effect'
import { type ExternalProcessResult, ExternalAgentFailure } from '@maocode/agent-runtime-contracts'
import type { ProcessRequest } from './process.ts'

/** stderr kept for the run's reason line: enough for the CLI's own error, never the whole transcript. */
const stderrLines = 20

/**
 * A local copy of fleet's `fleet.exec` output, frame for frame: this package streams a turn through that operation by id
 * (like ai-accounts calls `fleet.run`), so the fleet plugin stays optional and no import order binds the two.
 */
const FleetExecEvent = Schema.Union([
  Schema.TaggedStruct('Stdout', { text: Schema.String }),
  Schema.TaggedStruct('Stderr', { text: Schema.String }),
  /**
   * The files the turn changed, applied into this workspace by `fleet.exec` before the exit. `conflicts` names the paths
   * left as they were because this side had changed them during the turn.
   */
  Schema.TaggedStruct('Applied', { changed: Schema.Number, conflicts: Schema.Array(Schema.String), truncated: Schema.Boolean }),
  Schema.TaggedStruct('Exited', {
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.String),
    timedOut: Schema.Boolean,
    ranOn: Schema.String,
  }),
])
type FleetExecEvent = typeof FleetExecEvent.Type

export interface RemoteProcessRequest<E> extends ProcessRequest<E> {
  /** The connected fleet worker whose profile holds the leased account. */
  readonly workerId: string
  /** The workspace root to snapshot and run the CLI in, on the worker. */
  readonly workspace: string
  /**
   * A program run once in that snapshot before the CLI (`ExternalRuntimeOptions.remoteSetup`): the turn's dependencies.
   * Absent by default.
   */
  readonly setup?: ReadonlyArray<string> | undefined
  /** Kill the turn's process group on the worker after this long; the outcome then names the limit it hit. */
  readonly timeoutMs: number
}

const tail = (lines: ReadonlyArray<string>) => lines.slice(-stderrLines).join('\n')

/** An operation's own error, as far as its recovery path needs to be readable: its tag, message and hint. */
const InnerFailure = Schema.Struct({ _tag: Schema.String, message: Schema.optionalKey(Schema.String), hint: Schema.optionalKey(Schema.String) })
const decodeInner = Schema.decodeUnknownOption(InnerFailure)

/**
 * `fleet.exec` refused because no worker with that id is connected. `fleet.exec` emits it before it snapshots the
 * workspace or dispatches anything, so a turn that hits it started nothing on the worker and may run as another account.
 * Nothing else carries that proof: a lost connection after dispatch, a timeout or a refused frame says nothing about what
 * already ran, so those stay failures. Private to this package: the turn is the only caller that can act on it.
 */
export class RemoteTurnNotDispatched extends Schema.TaggedError<RemoteTurnNotDispatched>()('RemoteTurnNotDispatched', {
  workerId: Schema.String,
  /** The workers connected when the call was refused, so the reason can name what is. */
  live: Schema.Array(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

/** fleet's own `NoSuchWorker`, as it crosses the wire: the worker asked for and the ones connected instead. */
const NotDispatched = Schema.Struct({ _tag: Schema.Literal('NoSuchWorker'), workerId: Schema.String, live: Schema.Array(Schema.String) })
const decodeNotDispatched = Schema.decodeUnknownOption(NotDispatched)

/**
 * A by-id call fails with `OperationFailed` wrapping the operation's own error (`FleetFailure`, …): its message and hint
 * are the ones a user can act on, so the run's reason carries them instead of the wire wrapper.
 */
const failureOf = (wire: WireError): ExternalAgentFailure | RemoteTurnNotDispatched => {
  if (wire._tag === 'ResolutionError')
    return new ExternalAgentFailure({
      message: 'fleet.exec is not registered in this installation',
      hint: 'Load the fleet plugin (fleet.enabled) so turns can run on the worker that holds the account, or move the account to this machine.',
    })
  if (wire._tag === 'OperationFailed') {
    const absent = decodeNotDispatched(wire.error)
    if (Option.isSome(absent))
      return new RemoteTurnNotDispatched({
        workerId: absent.value.workerId,
        live: [...absent.value.live],
        message: `the account this turn runs as lives on worker ${absent.value.workerId}, which is not connected: the turn never started there`,
        hint: `Connect that worker (\`mao worker join <url> --token <token>\` on the machine; fleet.workers lists the ones connected${absent.value.live.length === 0 ? ', and none is now' : `: ${absent.value.live.join(', ')}`}), or let the turn run as an account that lives elsewhere (accounts.list shows where each profile is). The turn started nothing, so retrying it repeats no work.`,
      })
    const inner = decodeInner(wire.error)
    if (inner._tag === 'Some')
      return new ExternalAgentFailure({
        message: `the worker running this turn failed: ${inner.value.message ?? inner.value._tag}`,
        hint: inner.value.hint ?? 'Check that the worker is connected (fleet.workers) and has the CLI installed, then retry the turn.',
      })
  }
  return new ExternalAgentFailure({
    message: `the worker running this turn failed: ${wire._tag}`,
    hint: 'Check that the worker is connected (fleet.workers) and has the CLI installed, then retry the turn.',
  })
}

const frameUnderstood = new ExternalAgentFailure({
  message: 'the worker streamed a frame this runtime does not understand',
  hint: 'Upgrade maocode on this machine and on the worker (`mao upgrade`) so both speak the same fleet protocol, then retry agent.run.',
})

const decodeEvent = Schema.decodeUnknownEffect(Schema.toCodecJson(FleetExecEvent))

/**
 * Runs one CLI turn on the fleet worker that holds the leased account: `fleet.exec` streams the worker's stdout and
 * stderr here, so event parsing, messages, usage and the OSC escapes are the same code as a local turn. Interrupting the
 * fiber sends the op's cancel, which kills the CLI's process group on the worker.
 */
export const runRemoteExternalProcess = <E>(
  request: RemoteProcessRequest<E>,
): Effect.Effect<ExternalProcessResult, E | ExternalAgentFailure | RemoteTurnNotDispatched, Kernel> =>
  Effect.scoped(
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const stdin = request.protocol.stdin(request.prompt)
      // A report file is a path on the machine this process runs on: a worker cannot hand one back, so a protocol that
      // needs it (Vibe) keeps no session or usage for a remote turn.
      if (request.protocol.report !== undefined)
        yield* Effect.logWarning('this CLI reports its session and usage in a file, which a fleet worker cannot return; this turn keeps neither', {
          binary: request.binary,
          worker: request.workerId,
        })
      const args = [
        ...request.extraArgs,
        ...request.protocol.args({
          prompt: request.prompt,
          sessionId: request.sessionId,
          fullAccess: request.fullAccess,
          model: request.model,
          exportDir: null,
          // The run directory on the worker is a folder no trust list here knows, so a CLI that reads project
          // instructions only in trusted folders reads this project's AGENTS.md anyway.
          trustWorkspace: true,
        }),
      ]
      const scanner = makeOscScanner()
      const stderr = yield* Ref.make<ReadonlyArray<string>>([])
      const stderrPending = yield* Ref.make('')
      const unhandled = yield* Ref.make(0)
      const seen = yield* Ref.make(0)
      const stopped = yield* Ref.make<{ readonly exitCode: number | null; readonly signal: string | null; readonly timedOut: boolean } | null>(null)
      const applied = yield* Ref.make<{ readonly changed: number; readonly conflicts: ReadonlyArray<string>; readonly truncated: boolean } | null>(null)
      const remainder = yield* Ref.make('')

      /** Text without notification escapes; a sequence split across chunks is held until it completes. */
      const scan = (text: string) =>
        Effect.gen(function* () {
          const scanned = scanner.push(text)
          const notify = request.onNotifications
          if (scanned.notifications.length > 0 && notify !== undefined) yield* notify(scanned.notifications)
          return scanned.text
        })

      const handleLine = (line: string) =>
        Effect.gen(function* () {
          const parsed = request.protocol.parseLine(line)
          if (parsed._tag === 'None') {
            yield* Ref.update(unhandled, count => count + 1)
            return
          }
          yield* Ref.update(seen, count => count + 1)
          yield* request.onEvents(parsed.value)
        })

      /** Complete lines only, holding the cut last line for the next chunk; `end` reads it as the final line. */
      const feed = (text: string, end: boolean) =>
        Effect.gen(function* () {
          const combined = (yield* Ref.get(remainder)) + text
          const lines = combined.split('\n')
          const cut = lines.pop() ?? ''
          yield* Ref.set(remainder, end ? '' : cut)
          if (end && cut !== '') lines.push(cut)
          // In order: the CLI's lines are applied as produced (a session marker before the parts on the same line).
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
          for (const line of lines) yield* handleLine(line)
        })

      const handle = (frame: FleetExecEvent): Effect.Effect<void, E> =>
        Effect.gen(function* () {
          if (frame._tag === 'Exited') {
            yield* Ref.set(stopped, { exitCode: frame.exitCode, signal: frame.signal, timedOut: frame.timedOut })
            return
          }
          if (frame._tag === 'Applied') {
            // The turn's edits are already in the workspace here; a conflict is one this side changed meanwhile.
            yield* Ref.set(applied, { changed: frame.changed, conflicts: [...frame.conflicts], truncated: frame.truncated })
            if (frame.conflicts.length > 0)
              yield* Effect.logWarning('this turn edited files that changed here while it ran; their content here was kept', {
                worker: request.workerId,
                conflicts: frame.conflicts.join(', '),
                hint: 'Open those paths in the workspace and merge what the turn did on the worker by hand, or re-run the turn in full-access mode on a clean copy.',
              })
            return
          }
          const text = yield* scan(frame.text)
          if (frame._tag === 'Stderr') {
            const combined = (yield* Ref.get(stderrPending)) + text
            const lines = combined.split('\n')
            const cut = lines.pop() ?? ''
            yield* Ref.set(stderrPending, cut)
            yield* Ref.update(stderr, kept => [...kept, ...lines.filter(line => line !== '')].slice(-stderrLines))
            return
          }
          yield* feed(text, false)
        })

      const exec = {
        workerId: request.workerId,
        binary: request.binary,
        args,
        env: request.environment,
        workspace: request.workspace,
        // The worker kills the CLI's process group at this limit and ends the stream with `Exited { timedOut: true }`.
        timeoutMs: request.timeoutMs,
      }
      // Absent, not null: a turn with no `remoteSetup` sends no setup at all, and a worker from before it ignores the key.
      const withSetup = request.setup === undefined ? exec : { ...exec, setup: [...request.setup] }
      // Absent, not null: no stdin at all, as for a local spawn with stdin: 'ignore'.
      const collect = kernel.streamEncoded('fleet.exec', stdin === null ? withSetup : { ...withSetup, stdin }).pipe(
        Stream.mapError(failureOf),
        Stream.mapEffect(frame => decodeEvent(frame).pipe(Effect.mapError(() => frameUnderstood))),
        Stream.runForEach(handle),
        // A sequence or line cut by the stream's end is still text the CLI produced.
        Effect.andThen(Effect.suspend(() => feed(scanner.flush(), true))),
      )

      const fiber = yield* Effect.forkScoped(collect)
      request.register(Effect.ignore(Fiber.interrupt(fiber)))
      yield* Effect.addFinalizer(() => Effect.sync(request.unregister))
      const exit = yield* Effect.exit(Fiber.join(fiber))
      const outcome = yield* Ref.get(stopped)
      const pendingStderr = yield* Ref.get(stderrPending)
      const edits = yield* Ref.get(applied)
      const collected = {
        // A last stderr line without its newline is still the CLI's error.
        stderr: tail([...(yield* Ref.get(stderr)), ...(pendingStderr === '' ? [] : [pendingStderr])]),
        unhandledLines: yield* Ref.get(unhandled),
        events: yield* Ref.get(seen),
        ranOn: request.workerId,
      }
      // Absent when the worker sent no patch: an older worker, or a turn that changed nothing.
      const withEdits = edits === null ? collected : { ...collected, edits }
      if (!Exit.isSuccess(exit)) {
        // The interrupt path: interrupting the fiber closed the stream, which sent `fleet.exec`'s cancel and killed the
        // worker's process group. That is an outcome, not a crash: the run decides what it means.
        if (Cause.hasInterrupts(exit.cause)) return { exitCode: null, signal: 'interrupted', ...withEdits }
        return yield* Effect.failCause(exit.cause)
      }
      const ended = { exitCode: outcome?.exitCode ?? null, signal: outcome?.signal ?? null, ...withEdits }
      // A timed-out turn is an outcome the run reports as such: it names the limit its process group hit.
      return outcome?.timedOut === true ? { ...ended, timedOutAfterMs: request.timeoutMs } : ended
    }),
  ).pipe(Effect.withSpan('agent remote turn', { attributes: { binary: request.binary, worker: request.workerId } }))
