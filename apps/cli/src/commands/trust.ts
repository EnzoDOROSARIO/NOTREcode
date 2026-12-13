import type { TrustReport } from '@notrecode/runtime-contracts/services'
import { trustGrant, trustStatus } from '@notrecode/runtime'
import { Effect } from 'effect'
import { withCaller } from '../caller.ts'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/** Trust needs no capability: the runtime plugin serves its operations in every profile. */
const core = { capabilities: [] } as const

/** What trusting the project would load: the config keys, the `.notrecode/` files and the plugin directories. */
const describeLoads = (report: TrustReport) =>
  Effect.gen(function* () {
    const out = yield* Output
    const loads = report.loads
    if (loads.config !== null) yield* out.line(`config  ${loads.config.path} (${loads.config.keys.length === 0 ? 'no keys' : loads.config.keys.join(', ')})`)
    for (const file of loads.files) yield* out.line(`file    .notrecode/${file}`)
    for (const file of loads.large) yield* out.line(`large   .notrecode/${file} (fingerprinted by size, mtime and its first and last 64 KiB)`)
    for (const plugin of loads.plugins) yield* out.line(`plugin  ${plugin}`)
    for (const file of loads.hooks) yield* out.line(`hooks   ${file} (each still needs notre hooks approve)`)
    for (const directory of loads.directories) yield* out.line(`plugins ${directory.directory}${directory.exists ? '' : ' (missing)'}`)
  })

const summary = (report: TrustReport) => `${report.status}\t${report.source}\t${report.project}`

/**
 * `notre trust`: shows what the project would load, asks once (or `--yes`), then records the human grant. An already
 * trusted project is reported unchanged, so the command is safe to repeat.
 */
const grant = (target: RemoteTarget, options: { readonly yes: boolean }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const before = yield* caller.invoke(trustStatus, {}).pipe(Effect.mapError(cliErrors.renderError))
      if (before.status === 'trusted') return yield* render(before, out.line(`${summary(before)}\talready trusted`))
      // The preview goes to stderr: stdout keeps only the result, so `--json` output stays one document.
      if (!options.yes) {
        yield* out.status(`${before.project} is ${before.status}; trusting it loads:`)
        yield* describeLoads(before).pipe(Effect.provideService(Output, { ...out, line: text => out.status(text) }))
      }
      const accepted = yield* confirm({
        yes: options.yes,
        question: `Trust ${before.project}? Its .notrecode/ plugins and hooks will run as you.`,
        unattended: {
          message: `${before.project} is ${before.status} and nobody can be asked (stdin is not a terminal, or --json)`,
          hint: 'Re-run `notre trust --yes` to trust it, or `notre trust status` to see what it would load first.',
        },
      })
      if (!accepted)
        return yield* cliErrors.failure(`${before.project} stays ${before.status}`, 'Run `notre trust` again when you want its .notrecode/ to load.')
      const granted = yield* caller.invoke(trustGrant, { confirm: true }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(granted, out.line(`${summary(granted)}\ttrusted; its .notrecode/ loads from the next command`))
    }),
  )

/** The trust commands, grouped so the module has one export. */
export const trust = { grant }
