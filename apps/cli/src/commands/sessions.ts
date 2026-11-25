import { type SessionSource, sessionsEnable } from '@maocode/sessions/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const capabilities = ['sessions'] as const

const enable = (options: { readonly source: SessionSource; readonly enabled: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const status = yield* kernel.invoke(sessionsEnable, options).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          status,
          out.line(`${status.source}\t${status.enabled ? 'enabled' : 'disabled'}${status.enabled ? '' : ' (its sessions were dropped from the index)'}`),
        )
        yield* out.status(status.hint)
      }),
    { capabilities },
  )

/** The session archive commands, grouped so the module has one export. */
export const sessionsCommands = { enable }
