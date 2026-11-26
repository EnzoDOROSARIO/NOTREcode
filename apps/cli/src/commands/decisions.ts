import { decisionsRecent } from '@maocode/observability'
import { Effect } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/** How many verdicts `mao decisions` shows when `--limit` is omitted. */
const defaultLimit = 20

const verdictLabel = (verdict: { readonly _tag: string; readonly reason?: string }) =>
  verdict.reason === undefined ? verdict._tag : `${verdict._tag}: ${verdict.reason}`

/**
 * The guard verdicts this installation recorded: the runtime persists them in SQLite (`sqlDecisionRing`), so a fresh
 * `mao decisions` also lists what `mao serve`, the REPL or another command recorded.
 */
const recent = (limit: number | undefined, target: RemoteTarget) =>
  withCaller(target, { capabilities: [], pluginLoad: 'off' }, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const found = yield* caller.invoke(decisionsRecent, { limit: limit ?? defaultLimit }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        found,
        found.entries.length === 0
          ? out.line('no guard verdicts yet; one is recorded whenever a call is asked, deferred or denied, by any mao process on this installation.')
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
