import { type TrustReport, trustGrant, trustRevoke, trustStatus } from '@maocode/runtime'
import { Effect } from 'effect'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** Trust needs no capability: the runtime plugin serves the three operations in every profile. */
const core = { capabilities: [] } as const

/** What trusting the project would load: the config keys, the `.maocode/` files and the plugin directories. */
const describeLoads = (report: TrustReport) =>
  Effect.gen(function* () {
    const out = yield* Output
    const loads = report.loads
    if (loads.config !== null) yield* out.line(`config  ${loads.config.path} (${loads.config.keys.length === 0 ? 'no keys' : loads.config.keys.join(', ')})`)
    for (const file of loads.files) yield* out.line(`file    .maocode/${file}`)
    for (const plugin of loads.plugins) yield* out.line(`plugin  ${plugin}`)
    for (const directory of loads.directories) yield* out.line(`plugins ${directory.directory}${directory.exists ? '' : ' (missing)'}`)
  })

const summary = (report: TrustReport) => `${report.status}\t${report.source}\t${report.project}`

const status = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const report = yield* kernel.invoke(trustStatus, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          report,
          Effect.gen(function* () {
            yield* out.line(summary(report))
            yield* out.line(`fingerprint ${report.fingerprint}`)
            yield* describeLoads(report)
            if (report.hint !== null) yield* out.status(report.hint)
          }),
        )
      }),
    core,
  )

/**
 * `mao trust`: shows what the project would load, asks once (or `--yes`), then records the human grant. An already
 * trusted project is reported unchanged, so the command is safe to repeat.
 */
const grant = (options: { readonly yes: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const before = yield* kernel.invoke(trustStatus, {}).pipe(Effect.mapError(cliErrors.renderError))
        if (before.status === 'trusted') return yield* render(before, out.line(`${summary(before)}\talready trusted`))
        // The preview goes to stderr: stdout keeps only the result, so `--json` output stays one document.
        if (!options.yes) {
          yield* out.status(`${before.project} is ${before.status}; trusting it loads:`)
          yield* describeLoads(before).pipe(Effect.provideService(Output, { ...out, line: text => out.status(text) }))
        }
        const accepted = yield* confirm({
          yes: options.yes,
          question: `Trust ${before.project}? Its .maocode/ plugins and hooks will run as you.`,
          unattended: {
            message: `${before.project} is ${before.status} and nobody can be asked (stdin is not a terminal, or --json)`,
            hint: 'Re-run `mao trust --yes` to trust it, or `mao trust status` to see what it would load first.',
          },
        })
        if (!accepted) return yield* cliErrors.failure(`${before.project} stays ${before.status}`, 'Run `mao trust` again when you want its .maocode/ to load.')
        const granted = yield* kernel.invoke(trustGrant, { confirm: true }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(granted, out.line(`${summary(granted)}\ttrusted; its .maocode/ loads from the next command`))
      }),
    core,
  )

const revoke = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const report = yield* kernel.invoke(trustRevoke, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          report,
          Effect.gen(function* () {
            yield* out.line(summary(report))
            if (report.status === 'trusted')
              yield* out.status(`still trusted through ${report.source}; that setting is not a grant \`mao trust revoke\` can remove.`)
          }),
        )
      }),
    core,
  )

/** The trust commands, grouped so the module has one export. */
export const trust = { grant, revoke, status }
