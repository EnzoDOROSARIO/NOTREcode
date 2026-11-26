import { Clock, Duration, Effect, Option, type PlatformError, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { redactText } from '@maocode/memory/redaction'
import type { CheckDefinition, CheckResult } from './contracts.ts'
import { TestReport } from './report.ts'

export const defaultTimeoutMs = 120_000

const decoder = new TextDecoder()

/** Keeps only the last `limit` bytes of a stream, so a chatty check never holds its whole output in memory. */
const tail = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>, limit: number) =>
  Stream.runFold(
    stream,
    (): { chunks: Array<Uint8Array>; size: number; dropped: number } => ({ chunks: [], size: 0, dropped: 0 }),
    (state, chunk) => {
      const chunks = [...state.chunks, chunk]
      let size = state.size + chunk.length
      let dropped = state.dropped
      while (chunks.length > 1 && size - (chunks[0]?.length ?? 0) >= limit) {
        const first = chunks.shift()
        size -= first?.length ?? 0
        dropped += first?.length ?? 0
      }
      return { chunks, size, dropped }
    },
  ).pipe(
    Effect.map(state => {
      const bytes = new Uint8Array(state.size)
      let offset = 0
      for (const chunk of state.chunks) {
        bytes.set(chunk, offset)
        offset += chunk.length
      }
      const kept = bytes.length > limit ? bytes.subarray(bytes.length - limit) : bytes
      const dropped = state.dropped + bytes.length - kept.length
      const text = decoder.decode(kept).replace(/^\uFFFD+/u, '')
      return dropped > 0 ? `… (${dropped} bytes dropped)\n${text}` : text
    }),
  )

/**
 * Runs one check without a shell in `cwd`, killing it after its timeout. A command that cannot start is an `error`
 * result, not a failure of the run: the receipt says what to fix. The test report is parsed from the whole kept output,
 * so the summary survives even when `outputTail` is 0.
 */
export const runCheck = (input: { readonly check: CheckDefinition; readonly cwd: string; readonly outputTail: number }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const check = input.check
    const timeoutMs = check.timeoutMs ?? defaultTimeoutMs
    const keep = Math.max(input.outputTail, 64 * 1024)
    const startedAt = yield* Clock.currentTimeMillis
    const result = (fields: { readonly status: CheckResult['status']; readonly exitCode: number | null; readonly output: string }) =>
      Effect.map(Clock.currentTimeMillis, (now): CheckResult => ({
        checkId: check.id,
        label: check.label ?? check.id,
        status: fields.status,
        required: check.required ?? true,
        exitCode: fields.exitCode,
        startedAt,
        durationMs: Math.max(0, now - startedAt),
        output: input.outputTail === 0 ? '' : redactText(fields.output).text.slice(-input.outputTail),
        tests: TestReport.parse(fields.output),
      }))
    const ran = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(check.command, [...(check.args ?? [])], { cwd: input.cwd, extendEnv: true, stdin: 'ignore', forceKillAfter: '2 seconds' }),
        )
        const [exitCode, stdout, stderr] = yield* Effect.all([handle.exitCode, tail(handle.stdout, keep), tail(handle.stderr, keep)], {
          concurrency: 'unbounded',
        })
        return { exitCode: Number(exitCode), output: [stdout, stderr].filter(text => text !== '').join('\n') }
      }),
    ).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)), Effect.result)
    if (ran._tag === 'Failure')
      return yield* result({
        status: 'error',
        exitCode: null,
        output: `${check.command} could not start: ${ran.failure.message}. Check that it is installed and on PATH (or give an absolute path), and that the directory exists.`,
      })
    if (Option.isNone(ran.success))
      return yield* result({ status: 'timed-out', exitCode: null, output: `killed after ${timeoutMs} ms; raise this check's timeoutMs or speed it up.` })
    return yield* result({
      status: ran.success.value.exitCode === 0 ? 'passed' : 'failed',
      exitCode: ran.success.value.exitCode,
      output: ran.success.value.output,
    })
  }).pipe(Effect.withSpan('check run', { attributes: { check: input.check.id } }))
