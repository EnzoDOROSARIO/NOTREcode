import { Duration, Effect, Fiber, Option, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { ToCompletion } from './command-to-completion.ts'

/**
 * What a command's output reads as once a caller bounds it: the tail of it, with the count of what was dropped, because
 * the end of a failure says why. `decode` takes the chunks a capture already holds; `capture` reads a stream into the
 * same text while keeping at most `maxBytes` in memory. Both answer byte for byte the same.
 */
export interface BoundedOutput {
  readonly decode: (chunks: ReadonlyArray<Uint8Array>) => string
  readonly capture: <E, R>(stream: Stream.Stream<Uint8Array, E, R>) => Effect.Effect<string, E, R>
  /** `capture`, and whether anything was dropped. */
  readonly captureTail: <E, R>(stream: Stream.Stream<Uint8Array, E, R>) => Effect.Effect<{ readonly text: string; readonly truncated: boolean }, E, R>
}

const decoder = new TextDecoder()

/**
 * Bounds one command's output at `maxBytes`: the whole text while it fits, else its last `maxBytes` bytes behind a line
 * naming what was dropped. The cut lands on a byte, and a leading partial character's continuation bytes are skipped,
 * so it is never printed as `U+FFFD`; a replacement character the command printed is kept. `maxBytes` may differ per
 * call (a `jj file list` on a monorepo prints far more paths than a diff does).
 */
export const boundedOutput = (options: { readonly maxBytes: number }): BoundedOutput => {
  /** `kept` is the tail of `droppedBefore + kept.length` bytes that arrived. */
  const report = (kept: Uint8Array, droppedBefore: number): string => {
    const dropped = Math.max(0, droppedBefore + kept.length - options.maxBytes)
    if (dropped === 0) return decoder.decode(kept)
    let start = Math.max(0, kept.length - options.maxBytes)
    // A UTF-8 character is at most 4 bytes: skipping up to 3 continuation bytes lands past the cut's partial one, and
    // stops before anything that starts a character of its own (a printed `U+FFFD` starts with `0xEF`).
    for (let skipped = 0; skipped < 3 && start < kept.length && ((kept[start] ?? 0) & 0xc0) === 0x80; skipped += 1) {
      start += 1
    }
    return `… (${dropped} bytes dropped)\n${decoder.decode(kept.subarray(start))}`
  }

  const concatenate = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
    const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0))
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    return bytes
  }

  /** The kept tail of a stream: its chunks, their total size, and how many bytes left the window. */
  interface OutputWindow {
    readonly chunks: ReadonlyArray<Uint8Array>
    readonly size: number
    readonly dropped: number
  }

  const captureTail = <E, R>(stream: Stream.Stream<Uint8Array, E, R>) =>
    Stream.runFold(
      stream,
      (): OutputWindow => ({ chunks: [], size: 0, dropped: 0 }),
      (state, chunk) => {
        const chunks = [...state.chunks, chunk]
        let size = state.size + chunk.length
        let dropped = state.dropped
        // Whole chunks leave, oldest first, while the window still holds `maxBytes`: never a partial one, so the text
        // stays exact. The window keeps at most `maxBytes` plus the last chunk's length.
        while (chunks.length > 1 && size - (chunks[0]?.length ?? 0) >= options.maxBytes) {
          const first = chunks.shift()
          size -= first?.length ?? 0
          dropped += first?.length ?? 0
        }
        return { chunks, size, dropped }
      },
    ).pipe(
      Effect.map(state => {
        const kept = concatenate(state.chunks)
        return { text: report(kept, state.dropped), truncated: state.dropped + kept.length > options.maxBytes }
      }),
    )

  return {
    decode: chunks => report(concatenate(chunks), 0),
    capture: stream => Effect.map(captureTail(stream), tail => tail.text),
    captureTail,
  }
}

/** One process run: its exit code (`null` when a signal or the timeout ended it), and the bounded tail of each stream. */
interface CapturedProcess {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  /** Either stream passed `maxBytes`, so its text starts with what was dropped. */
  readonly truncated: boolean
  /** The timeout passed: the process group was killed and the streams hold what it printed until then, or, for a run that `writes`, it goes on and they are empty. */
  readonly timedOut: boolean
}

const leftRunning: CapturedProcess = { exitCode: null, stdout: '', stderr: '', truncated: false, timedOut: true }

/**
 * Runs one program to its end and keeps the tail of both streams, the one runner every plugin that only needs a
 * command's output shares. Never a terminal prompt (`stdin` is closed); past `timeout` the process group gets SIGTERM,
 * then SIGKILL a second later, and the answer says `timedOut` with what it printed until then. A program the platform
 * cannot spawn fails with its `PlatformError`. A command that `writes` a repository is never killed. Long-lived supervised processes do not belong here.
 */
export const captureProcess = Effect.fn('process run')(function* (input: {
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Run `command` through the platform shell; only for a command line a person wrote. */
  readonly shell?: boolean | undefined
  readonly timeout: Duration.Input
  readonly maxBytes: number
  /**
   * The command rewrites a repository's refs: neither the timeout nor a caller that goes away kills it (`ToCompletion`), so
   * `timeout` is only how long the caller waits.
   */
  readonly writes?: boolean | undefined
}) {
  yield* Effect.annotateCurrentSpan({ command: input.command.split(/\s/u)[0] ?? input.command })
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const stdout = boundedOutput({ maxBytes: input.maxBytes })
  const stderr = boundedOutput({ maxBytes: input.maxBytes })
  const run = Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(input.command, [...(input.args ?? [])], {
          cwd: input.cwd,
          env: input.env,
          extendEnv: true,
          shell: input.shell ?? false,
          stdin: 'ignore',
          forceKillAfter: '1 second',
        }),
      )
      const out = yield* Effect.forkScoped(stdout.captureTail(handle.stdout))
      const err = yield* Effect.forkScoped(stderr.captureTail(handle.stderr))
      const exited = yield* handle.exitCode.pipe(
        Effect.map((code): number | null => Number(code)),
        Effect.orElseSucceed(() => null),
        Effect.timeoutOption(input.writes === true ? Duration.infinity : input.timeout),
      )
      if (Option.isNone(exited)) yield* Effect.ignore(handle.kill({ forceKillAfter: '1 second' }))
      const [outTail, errTail] = yield* Effect.all([Fiber.join(out), Fiber.join(err)])

      return {
        exitCode: Option.getOrNull(exited),
        stdout: outTail.text,
        stderr: errTail.text,
        truncated: outTail.truncated || errTail.truncated,
        timedOut: Option.isNone(exited),
      } satisfies CapturedProcess
    }),
  )
  const captured = input.writes === true ? Option.getOrElse(yield* ToCompletion.within(run, input.timeout), () => leftRunning) : yield* run
  yield* Effect.annotateCurrentSpan({ exitCode: captured.exitCode ?? (captured.timedOut ? 'timeout' : 'signal') })

  return captured
})
