import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { exposedManifest } from './manifest.ts'
import { exposedPlan } from './plan.ts'

/** `notre ops exposed`: the generated commands, the operations hand-written ones override, and where the manifest lives. */
export const exposedReport = (options: { readonly refresh: boolean }) =>
  Effect.gen(function* () {
    const out = yield* Output
    if (options.refresh) yield* withCliRuntime(({ kernel }) => exposedManifest.write(kernel).pipe(Effect.mapError(cliErrors.renderError)))
    const manifest = yield* exposedManifest.inspect.pipe(Effect.mapError(cliErrors.renderError))
    const commands = exposedPlan.commands({ operations: manifest.operations })
    const report = {
      file: manifest.file,
      fresh: manifest.fresh,
      commands: commands.map(command => ({
        path: command.path.join(' '),
        operation: command.exposed.operation,
        destructive: command.destructive,
        flags: command.fields.map(field => `--${field.flag}`),
      })),
      overridden: exposedPlan.overrides({ operations: manifest.operations }),
      dropped: exposedPlan.dropped({ operations: manifest.operations }),
      // No shorthand, and why: a letter two verbs share is kept by neither, and never given to a third.
      withheld: exposedPlan.withheld({ operations: manifest.operations }),
      // A letter two plugins claimed that nobody settled: `cli.aliases` names the operation that runs it.
      clashes: exposedPlan.aliasClashes({ operations: manifest.operations }),
    }
    yield* render(
      report,
      Effect.gen(function* () {
        yield* out.line(`${report.file} (${report.fresh ? 'current' : 'stale: `notre ops exposed --refresh` or any `notre --help` rebuilds it'})`)
        for (const command of report.commands)
          yield* out.line(`notre ${command.path}\t${command.operation}${command.destructive ? '\tdestructive' : ''}\t${command.flags.join(' ')}`)
        for (const each of report.overridden) yield* out.line(`${each.operation}\tby notre ${each.by ?? '?'}`)
        for (const each of report.dropped)
          yield* out.line(`${each.operation}\t${each.alias ? 'alias ' : ''}notre ${each.path} dropped: ${each.reason}; run it with ${each.fallback}`)
        for (const each of report.withheld) yield* out.line(`notre ${each.path}\tno shorthand: ${each.reason}`)
        for (const clash of report.clashes)
          yield* out.line(
            `-${clash.letter}\tclash: ${clash.claims.map(claim => claim.operation).join(' and ')}; choose one with \`notre config set cli.aliases '{"${clash.letter}":"${clash.claims[0]?.operation ?? ''}"}'\``,
          )
      }),
    )
  })
