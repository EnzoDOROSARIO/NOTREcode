import { codeDiagnostics } from '@maocode/code-intel/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** `code.diagnostics` resolves paths against `workspace.root`, which tools-core answers. */
const profile = { capabilities: ['tools', 'code-intel'] } as const

/** Language-server diagnostics for the named files, errors first; files no server answered for are listed on stderr. */
const diagnostics = (options: { readonly paths: ReadonlyArray<string>; readonly timeoutMs: number | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const [first, ...rest] = options.paths
        if (first === undefined)
          return yield* cliErrors.failure(
            'name the files to check',
            'Run `mao code diagnostics <file…>` with paths relative to the project (TypeScript and JavaScript start a server).',
            'missing_required',
          )
        const paths: [string, ...Array<string>] = [first, ...rest]
        const input = options.timeoutMs === undefined ? { paths } : { paths, timeoutMs: options.timeoutMs }
        const result = yield* kernel.invoke(codeDiagnostics, input).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            for (const diagnostic of result.diagnostics)
              yield* out.line(`${diagnostic.file}:${diagnostic.line}:${diagnostic.col}\t${diagnostic.severity}\t${diagnostic.message}`)
            if (result.diagnostics.length === 0 && result.checked.length > 0) yield* out.line(`no diagnostics in ${result.checked.length} file(s).`)
            if (result.truncated) yield* out.status('more diagnostics than the cap; fix these first.')
            for (const skipped of result.unchecked) yield* out.status(`unchecked ${skipped.file}: ${skipped.reason}`)
          }),
        )
      }),
    profile,
  )

/** The code-intelligence commands, grouped so the module has one export. */
export const code = { diagnostics }
