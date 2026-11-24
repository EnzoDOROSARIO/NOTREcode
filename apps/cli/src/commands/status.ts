import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { runtimeInfo } from '@maocode/runtime'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** One compact status block: what the runtime booted, where its data is, which plugins are on. */
export const runStatus = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const info = yield* kernel.invoke(runtimeInfo, {}).pipe(Effect.mapError(cliErrors.renderError))
        const boot = info.bootMillis === null ? '' : ` · boot ${info.bootMillis} ms`
        yield* out.line(`maocode ${info.profile}${boot}`)
        yield* out.line(`home    ${info.home}`)
        yield* out.line(`who     ${info.participant.id} (${info.participant.kind})`)
        yield* out.line(`project ${info.project ?? '(none)'}`)
        yield* out.line(`sqlite  ${info.sqlite}`)
        yield* out.line(`plugins ${info.plugins.load} · builtins ${info.plugins.builtin.join(', ')}`)
        yield* out.line(`approvals ${info.approvals}`)
        if (info.server !== null) yield* out.line(`server  ${info.server.url}`)
      }),
    { capabilities: [] },
  )
