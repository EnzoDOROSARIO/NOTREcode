import { Effect } from 'effect'
import { commandTable } from '../command-table.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { exposedManifest } from './manifest.ts'
import { exposedPlan } from './plan.ts'

/** Which hand-written command stands in for an exposed operation: one at its path, or one that `replaces` it. */
const overriddenBy = (operation: string) =>
  commandTable.find(entry => entry.path === exposedPlan.pathOf(operation).join(' ') || (entry.replaces ?? []).includes(operation))?.path

/** `mao ops exposed`: the generated commands, the operations hand-written ones override, and where the manifest lives. */
export const exposedReport = (options: { readonly refresh: boolean }) =>
  Effect.gen(function* () {
    const out = yield* Output
    if (options.refresh) yield* withCliRuntime(({ kernel }) => exposedManifest.write(kernel).pipe(Effect.mapError(cliErrors.renderError)))
    const manifest = yield* exposedManifest.inspect.pipe(Effect.mapError(cliErrors.renderError))
    const commands = exposedPlan.commands({ operations: manifest.operations })
    const generated = new Set(commands.map(command => command.exposed.operation))
    const report = {
      file: manifest.file,
      fresh: manifest.fresh,
      commands: commands.map(command => ({
        path: command.path.join(' '),
        operation: command.exposed.operation,
        destructive: command.destructive,
        flags: command.fields.map(field => `--${field.flag}`),
      })),
      overridden: manifest.operations
        .filter(operation => !generated.has(operation.operation))
        .map(operation => ({ operation: operation.operation, by: overriddenBy(operation.operation) ?? null })),
    }
    yield* render(
      report,
      Effect.gen(function* () {
        yield* out.line(`${report.file} (${report.fresh ? 'current' : 'stale: `mao ops exposed --refresh` or any `mao --help` rebuilds it'})`)
        for (const command of report.commands)
          yield* out.line(`mao ${command.path}\t${command.operation}${command.destructive ? '\tdestructive' : ''}\t${command.flags.join(' ')}`)
        for (const each of report.overridden) yield* out.line(`${each.operation}\tby mao ${each.by ?? '?'}`)
      }),
    )
  })
