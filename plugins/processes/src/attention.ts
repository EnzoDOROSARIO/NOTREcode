import { CurrentInvocation, type KernelHandleShape, type Participant } from '@maocode/kernel'
import { notificationsTerminal } from '@maocode/inbox/contracts'
import { scanOsc } from '@maocode/inbox/osc'
import { ParticipantRef } from '@maocode/threads/contracts'
import { Cause, Duration, Effect, FileSystem, Option, Path, Schema, Semaphore } from 'effect'
import { logWindow } from './protocol.ts'

/**
 * Who a process's terminal notifications go to and how far its log was read for them. The supervisor writes logs and
 * knows nothing of participants, so the plugin keeps this beside them: `<home>/processes/attention.json`.
 */
const Entry = Schema.Struct({
  log: Schema.String,
  /** Byte offset up to which the log was scanned; an unterminated escape at the end is read again next time. */
  cursor: Schema.Int,
  participant: Schema.NullOr(ParticipantRef),
  thread: Schema.NullOr(Schema.String),
})
type Entry = typeof Entry.Type

const State = Schema.Struct({ entries: Schema.Record(Schema.String, Entry) })
type State = typeof State.Type
const StateJson = Schema.fromJsonString(State)
const decodeState = Schema.decodeUnknownEffect(StateJson)
const encodeState = Schema.encodeEffect(StateJson)

const decoder = new TextDecoder()
const encoder = new TextEncoder()

const humanBehind = (participant: Participant): ParticipantRef | null => {
  const human = participant.kind === 'human' ? participant : participant.onBehalfOf?.kind === 'human' ? participant.onBehalfOf : undefined
  return human === undefined ? null : { id: human.id, kind: human.kind, installation: human.installation ?? null }
}

export interface Attention {
  /** Records the caller of `processes.start` as the recipient, from the log's current end (old output never notifies). */
  readonly track: (input: { readonly name: string; readonly log: string }) => Effect.Effect<void>
  /** One pass over every tracked log: new escapes become `notifications.terminal` calls. Returns how many were sent. */
  readonly scan: (handle: KernelHandleShape) => Effect.Effect<number>
}

export const makeAttention = (options: { readonly home: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(options.home, 'processes', 'attention.json')
    const lock = yield* Semaphore.make(1)

    const read: Effect.Effect<State> = fs.readFileString(file).pipe(
      Effect.flatMap(decodeState),
      Effect.orElseSucceed((): State => ({ entries: {} })),
    )
    const write = (state: State) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true })
        const temporary = `${file}.${crypto.randomUUID()}.tmp`
        yield* fs.writeFileString(temporary, yield* encodeState(state))
        yield* fs.rename(temporary, file)
      }).pipe(Effect.catchCause(cause => Effect.logWarning('processes: could not save the notification cursor; a notification may repeat', { cause })))

    const sizeOf = (log: string) =>
      fs.stat(log).pipe(
        Effect.map(info => Number(info.size)),
        Effect.orElseSucceed(() => 0),
      )

    const track: Attention['track'] = input =>
      lock.withPermit(
        Effect.gen(function* () {
          const invocation = yield* Effect.serviceOption(CurrentInvocation)
          const participant = Option.match(invocation, { onNone: () => null, onSome: value => humanBehind(value.participant) })
          const thread = Option.match(invocation, { onNone: () => null, onSome: value => value.scope.thread ?? null })
          const state = yield* read
          const cursor = yield* sizeOf(input.log)
          yield* write({ entries: { ...state.entries, [input.name]: { log: input.log, cursor, participant, thread } } })
        }),
      )

    const readFrom = (log: string, from: number, size: number) =>
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* fs.open(log)
          const chunk = yield* handle.readAlloc(Math.min(size - from, logWindow.maxTailBytes), { position: BigInt(from) })
          return Option.getOrElse(chunk, () => new Uint8Array())
        }),
      ).pipe(Effect.orElseSucceed(() => new Uint8Array()))

    const scan: Attention['scan'] = handle =>
      lock
        .withPermit(
          Effect.gen(function* () {
            const state = yield* read
            let sent = 0
            let changed = false
            const entries: Record<string, Entry> = { ...state.entries }
            for (const [name, entry] of Object.entries(state.entries)) {
              const size = yield* sizeOf(entry.log)
              if (size === entry.cursor) continue
              // The log was replaced: start over at its beginning.
              const from = size < entry.cursor ? 0 : entry.cursor
              const bytes = yield* readFrom(entry.log, from, size)
              // A cut may split a character: leave its remainder for the next pass.
              const text = decoder.decode(bytes).replace(/\uFFFD+$/u, '')
              const result = scanOsc(text)
              const consumed = encoder.encode(text.slice(0, text.length - result.pending.length)).length
              entries[name] = { ...entry, cursor: from + consumed }
              changed = true
              if (result.notifications.length === 0 || entry.participant === null) continue
              const [first, ...rest] = result.notifications.map(found => ({ title: found.title, body: found.body }))
              if (first === undefined) continue
              const kernel = yield* handle.ready
              // Without the inbox there is nowhere to record it; the escape is still stripped from displayed output.
              if (Option.isNone(yield* Effect.option(kernel.operation(notificationsTerminal.id)))) continue
              yield* kernel
                .invoke(notificationsTerminal, {
                  source: { kind: 'process', id: name },
                  participant: entry.participant,
                  ...(entry.thread === null ? {} : { thread: entry.thread }),
                  notifications: [first, ...rest],
                })
                .pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      sent += 1 + rest.length
                    }),
                  ),
                  Effect.catchCause(cause =>
                    Effect.logWarning(`processes: the notification from ${name} could not be recorded`, { cause: Cause.pretty(cause) }),
                  ),
                )
            }
            if (changed) yield* write({ entries })
            return sent
          }),
        )
        .pipe(Effect.withSpan('processes attention scan'))

    const attention: Attention = { track, scan }
    return attention
  })

/** The background pass: sleeps first, so a boot never reads a log. */
export const pollAttention = (input: { readonly attention: Attention; readonly handle: KernelHandleShape; readonly every: number }) =>
  Effect.forever(Effect.andThen(Effect.sleep(Duration.millis(input.every)), input.attention.scan(input.handle)))
