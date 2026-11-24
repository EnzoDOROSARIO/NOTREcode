import { decisionsRecent } from '@maocode/observability'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { withCoreRuntime } from '../runtime.ts'

/** How many verdicts `mao decisions` shows when `--limit` is omitted. */
const defaultLimit = 20

const verdictLabel = (verdict: { readonly _tag: string; readonly reason?: string }) =>
  verdict.reason === undefined ? verdict._tag : `${verdict._tag}: ${verdict.reason}`

/**
 * The guard verdicts the current process recorded. The decisions ring lives in memory, so a fresh `mao` invocation
 * sees an empty one: the command is for a process that ran calls itself (`mao serve`, the REPL's `/decisions`).
 */
const recent = (limit: number | undefined) =>
  withCoreRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const found = yield* kernel.invoke(decisionsRecent, { limit: limit ?? defaultLimit }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        found,
        found.entries.length === 0
          ? out.line(
              'no guard verdicts in this process; they are recorded when a call is asked, deferred or denied. Run the command from `mao serve` or the REPL, then read `/decisions`.',
            )
          : Effect.forEach(
              found.entries,
              entry =>
                out.line(`${formats.isoTime(entry.at)}\t${verdictLabel(entry.verdict)}\t${entry.operationId}\t${entry.contribution}\t${entry.correlationId}`),
              { discard: true },
            ),
      )
    }),
  )

/** The decisions command, grouped so the module has one export. */
export const decisions = { recent }
