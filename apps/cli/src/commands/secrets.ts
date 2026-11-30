import { presentation } from '@maocode/cli-plugin/presentation'
import { toolsList } from '@maocode/mcp/contracts'
import { renderOutput } from '@maocode/runtime-contracts/render'
import { secretsList } from '@maocode/runtime-contracts/secrets'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCoreRuntime } from '../runtime.ts'

/**
 * `mao secrets`: the aliases this installation references, whether each is set and where it is used. The text is the
 * exposure's own rendering for `secrets.list` (read from the cached command manifest, never a second format), and
 * `--json` prints the report.
 */
const list = () =>
  withCoreRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const report = yield* kernel.invoke(secretsList, {}).pipe(Effect.mapError(cliErrors.renderError))
      // The exposure's own rendering for `secrets.list`, from the generation that just answered: one declaration, one
      // rendering, the same text the generated command printed. No rendering means the row count, and --json has rows.
      const listed = yield* kernel.invoke(toolsList, {}).pipe(Effect.mapError(cliErrors.renderError))
      const rendered = listed.tools.find(tool => tool.operation === secretsList.id)?.render
      // Nothing to list: what is empty and the one command that fills it, rather than a sentence explaining where a
      // `secret:ALIAS` reads its value — that is `mao help secrets`'s to say.
      const empty = report.secrets.length === 0 && report.problems.length === 0
      const spec = empty || rendered === undefined ? undefined : renderOutput({ spec: rendered, output: report })
      const lines = spec?.lines
      const human = empty
        ? Effect.forEach(
            presentation.emptyState({ subject: 'no secret references', next: { command: 'mao config set <key> secret:ALIAS' } }),
            text => out.line(text),
            { discard: true },
          )
        : lines === undefined
          ? out.line(`${report.secrets.length} secret references, ${report.problems.length} problems; \`--json\` prints every row.`)
          : Effect.forEach(lines, line => (line.status ? out.status(line.text) : out.line(line.text)), { discard: true })
      yield* render(report, human)
    }),
  )

/** `mao secrets`; `set` and `remove` are the secret-stores plugin's commands, `backends` is generated from its exposure. */
export const secrets = { list }
