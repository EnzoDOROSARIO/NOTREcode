import { presentation } from '@maocode/cli-plugin/presentation'
import { toolsList } from '@maocode/mcp/contracts'
import { renderOutput } from '@maocode/runtime-contracts/render'
import { secretsRemove, secretsSet } from '@maocode/runtime-contracts/secret-backends'
import { secretsList } from '@maocode/runtime-contracts/secrets'
import { Effect, Redacted, Schema, Stdio, Stream } from 'effect'
import { Prompt } from 'effect/cli'
import { withCaller } from '../caller.ts'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { withCoreRuntime } from '../runtime.ts'
import { CliSettings } from '../settings.ts'

/** The secret stores ship with the runtime's built-ins: a core profile serves them, so no capability is needed. */
const core = { capabilities: [] } as const

const noValue = cliErrors.failure(
  'no key was given',
  'Pipe the key on stdin (`printf %s "$KEY" | mao secrets set --for anthropic`), or run the command on a terminal and type it at the prompt.',
)

/** The whole of stdin, with the one newline a pipe adds removed: a key is one line, and the value never comes from a flag. */
const fromStdin = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const text = yield* Stream.mkString(Stream.decodeText(stdio.stdin)).pipe(
    Effect.mapError(() =>
      cliErrors.failure(
        'stdin could not be read',
        'Pipe the key in (`printf %s "$KEY" | mao secrets set --for anthropic`), or run the command on a terminal to type it.',
      ),
    ),
  )
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text
  return trimmed.endsWith('\r') ? trimmed.slice(0, -1) : trimmed
})

/**
 * The key: a masked prompt on a terminal, the whole of stdin otherwise (and with `--json`, which never prompts). Never a
 * flag: an argument would put the credential in `ps` and the shell's history.
 */
const readValue = Effect.gen(function* () {
  const settings = yield* CliSettings
  const stdio = yield* Stdio.Stdio
  const terminal = !settings.json && (yield* stdio.stdinIsTerminal)
  if (!terminal) {
    const text = yield* fromStdin
    if (text.length === 0) return yield* noValue
    return Redacted.make(text)
  }
  const typed = yield* Prompt.run(Prompt.Password({ message: 'Key (hidden):' })).pipe(
    Effect.catchTag('QuitError', () =>
      Effect.fail(cliErrors.failure('no key was typed', 'Run `mao secrets set --for <provider>` again, or pipe the key on stdin.')),
    ),
  )
  const text = Redacted.value(typed)
  if (text.length === 0) return yield* noValue
  return Redacted.make(text)
})

/** The `secrets.set` input, as the contract declares it, with its fields writable while the flags are applied. */
type SetSecretInput = { -readonly [Key in keyof Schema.Schema.Type<typeof secretsSet.input>]: Schema.Schema.Type<typeof secretsSet.input>[Key] }

/** `mao secrets set [alias] [--for <provider>] [--replace]`: stores a pasted key and says which store took it, where. */
const set = (target: RemoteTarget, options: { readonly alias?: string | undefined; readonly provider?: string | undefined; readonly replace: boolean }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const value = yield* readValue
      // Built field by field: an absent alias or provider is absent from the input, never `undefined` in it.
      const input: SetSecretInput = { value }
      if (options.alias !== undefined) input.alias = options.alias
      if (options.provider !== undefined) input.for = options.provider
      if (options.replace) input.replace = true
      const stored = yield* caller.invoke(secretsSet, input).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(stored, out.line(`Stored as ${stored.reference} in ${stored.store}: ${stored.location}.`))
    }),
  )

/** `mao secrets remove <alias> --yes`: deletes a stored alias; asks first, and fails closed without an answer. */
const remove = (target: RemoteTarget, options: { readonly alias: string; readonly yes: boolean }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const accepted = yield* confirm({
        yes: options.yes,
        question: `Delete ${options.alias} from this machine’s secret store?`,
        unattended: {
          message: `removing ${options.alias} needs --yes when nobody can be asked (stdin is not a terminal, or --json)`,
          hint: `Run \`mao secrets remove ${options.alias} --yes\` to delete it, or \`mao secrets backends\` to see which store holds it.`,
        },
      })
      if (!accepted) return yield* cliErrors.failure(`${options.alias} was not removed`, 'Nothing changed. Run the command again when you want it gone.')
      const input: Schema.Schema.Type<typeof secretsRemove.input> = { alias: options.alias, confirm: true }
      const removed = yield* caller.invoke(secretsRemove, input).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(removed, out.line(`Removed ${removed.alias} from ${removed.store}.`))
    }),
  )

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

/** The `mao secrets` verbs; `mao secrets backends` is generated from the exposure (`secrets.backends`). */
export const secrets = { list, set, remove }
