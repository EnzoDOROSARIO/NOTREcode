import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { openHealth } from '@notrecode/runtime-contracts/health'
import type { HotUpdatePatch } from '@notrecode/runtime-contracts/serve-restart'
import { Clock, Effect, Ref } from 'effect'

/**
 * What a hot server says about its web builds, whoever runs them: the watch child of `notre serve --hot` (`hot-web.ts`) or
 * the one build per update of a pinned server (`web-updates.ts`). Each step goes to the open pages (`serve.hot`), the log
 * and `notre health list`, where one failure stays open until a build answers it.
 */
export interface WebBuildNews {
  readonly started: Effect.Effect<void>
  /** The open pages keep the build they have: `problem` is the log's and the health list's line, `shown` the pages'. */
  readonly failed: (input: { readonly problem: string; readonly shown: string; readonly hint: string }) => Effect.Effect<void>
  /** A complete build is in the served directory: serves it, and answers the failure before it. */
  readonly ready: (input: { readonly line: string; readonly millis: string }) => Effect.Effect<void>
  /** The served build is the right one and nothing had to be built: answers the failure before it. */
  readonly unchanged: Effect.Effect<void>
}

const source = 'hot:web build'

/** The file a build error names at the start of its line, when it names one. */
const errorFileOf = (text: string): string | null => {
  const file = (text.split(' ')[0] ?? '').replace(/:\d+:\d+$/u, '')
  return /\.(?:[cm]?[jt]sx?|css|json|html|md)$/u.test(file) ? file : null
}

export const makeWebBuildNews = Effect.fn('web build news make')(function* (options: {
  readonly kernel: KernelShape
  readonly report: (line: string) => Effect.Effect<void>
  /** Where the rebuild stands and its last change, for the open pages (`serve.hot`). */
  readonly update: (next: HotUpdatePatch) => Effect.Effect<void>
}) {
  // By id: the health plugin may be off, and the CLI imports no plugin's runtime (a missing one is only not recorded).
  const health = (input: { readonly problem: string; readonly hint: string; readonly status?: 'recovered' }) =>
    options.kernel.invokeEncoded('health.report', { source, ...input }).pipe(Effect.ignore)
  // An earlier server's failure is this one's to answer: it builds the same files afresh when it starts.
  const [inherited, ...older] = yield* openHealth(name => name === source).pipe(Effect.provideService(Kernel, options.kernel))
  /** The failure `notre health list` shows now, answered by the next build that completes. */
  const failing = yield* Ref.make(inherited?.problem)
  yield* Effect.forEach(older, entry => health({ problem: entry.problem, hint: 'A later build failed differently.', status: 'recovered' }), { discard: true })
  const answered = Effect.flatMap(Ref.getAndSet(failing, undefined), problem =>
    problem === undefined ? Effect.void : health({ problem, hint: 'A later build completed.', status: 'recovered' }),
  )
  const news: WebBuildNews = {
    started: options.update({ phase: 'updating', problem: null }),
    failed: input =>
      Effect.gen(function* () {
        const previous = yield* Ref.getAndSet(failing, input.problem)
        const at = yield* Clock.currentTimeMillis
        yield* Effect.all([
          options.report(`hot: ${input.problem}`),
          options.update({
            phase: 'failed',
            problem: input.shown,
            last: { at, kind: 'web', what: 'Web UI', file: errorFileOf(input.shown), result: 'failed', detail: input.shown },
          }),
          previous === undefined || previous === input.problem
            ? Effect.void
            : health({ problem: previous, hint: 'A later build failed differently.', status: 'recovered' }),
          health({ problem: input.problem, hint: input.hint }),
        ])
      }),
    ready: input =>
      answered.pipe(
        Effect.andThen(options.kernel.refresh()),
        Effect.flatMap(() =>
          Effect.gen(function* () {
            const at = yield* Clock.currentTimeMillis
            yield* options.update({
              phase: 'idle',
              problem: null,
              last: { at, kind: 'web', what: 'Web UI', file: null, result: 'built', detail: `${input.millis} ms` },
            })
            yield* options.report(`hot: ${input.line}`)
          }),
        ),
        Effect.catch(error =>
          Effect.gen(function* () {
            const at = yield* Clock.currentTimeMillis
            yield* options.update({
              phase: 'failed',
              problem: `the new build was not served: ${error.message}`,
              last: { at, kind: 'web', what: 'Web UI', file: null, result: 'failed', detail: error.message },
            })
            yield* options.report(`hot: the new web build was not served: ${error.message}`)
          }),
        ),
      ),
    unchanged: Effect.andThen(answered, options.update({ phase: 'idle', problem: null })),
  }

  return news
})
