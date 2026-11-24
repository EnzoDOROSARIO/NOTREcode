import { pluginsHistory, pluginsRevert } from '@maocode/plugin-host'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** `plugins.history` and `plugins.revert` need the hot-plugin host, so these commands load plugins once instead of `off`. */
const pluginHostProfile = { capabilities: [] as const, pluginLoad: 'once' as const }

export const runPluginsHistory = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const history = yield* kernel.invoke(pluginsHistory, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          history,
          Effect.gen(function* () {
            if (history.length === 0) return yield* out.line('no plugin files have been loaded yet.')
            for (const entry of history) {
              const reason = entry.reason === undefined ? '' : ` — ${entry.reason}`
              const changed = entry.changed === undefined || entry.changed.length === 0 ? '' : ` (changed ${entry.changed.join(', ')})`
              yield* out.line(`#${entry.id}\t${formats.isoTime(entry.at)}\t${entry.status}${changed}${reason}`)
            }
          }),
        )
      }),
    pluginHostProfile,
  )

export const runPluginsRevert = (options: { readonly id: number; readonly restoreFiles: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const outcome = yield* kernel.invoke(pluginsRevert, { to: options.id, restoreFiles: options.restoreFiles }).pipe(Effect.mapError(cliErrors.renderError))
        yield* out.line(yield* formats.prettyJson(outcome))
      }),
    pluginHostProfile,
  )
