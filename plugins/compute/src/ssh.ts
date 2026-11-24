import { Effect, type Redacted, Schema } from 'effect'
import { Shell } from './shell.ts'

/** How to reach one host over ssh. Adapters that drive a host (compute-ssh, compute-firecracker) spread these fields. */
export const SshTarget = Schema.Struct({
  /** Stable name machines refer to (`compute.get` shows it in the handle). */
  name: Schema.NonEmptyString,
  /** What ssh dials: `user@host` or a `Host` alias from ~/.ssh/config. */
  target: Schema.NonEmptyString,
  port: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }))),
  /** Absolute path of the private key; omitted uses the ssh agent and ~/.ssh/config. */
  identityFile: Schema.optionalKey(Schema.String),
})
export type SshTarget = typeof SshTarget.Type

/** `ssh` arguments for one remote script: BatchMode (never a prompt), a connect timeout, then the script as one word. */
const args = (input: { readonly host: SshTarget; readonly connectTimeoutSeconds: number; readonly script: string }) => [
  '-o',
  'BatchMode=yes',
  '-o',
  `ConnectTimeout=${input.connectTimeoutSeconds}`,
  ...(input.host.port === undefined ? [] : ['-p', String(input.host.port)]),
  ...(input.host.identityFile === undefined ? [] : ['-i', input.host.identityFile]),
  input.host.target,
  input.script,
]

/**
 * Runs one script on a host through the ssh client at `sshPath` (absolute, no local shell). `stdin` is how a secret
 * reaches the remote shell (`read -r`): it is on neither command line. Fails with the stderr tail on a non-zero exit.
 */
const run = (input: {
  readonly sshPath: string
  readonly connectTimeoutSeconds: number
  readonly host: SshTarget
  readonly script: string
  readonly what: string
  readonly stdin?: Redacted.Redacted<string> | undefined
  /** What the user should do when the remote script itself fails. */
  readonly failureHint: string
  readonly timeoutMs?: number | undefined
}) =>
  Shell.run({
    command: input.sshPath,
    args: args({ host: input.host, connectTimeoutSeconds: input.connectTimeoutSeconds, script: input.script }),
    stdin: input.stdin,
    timeoutMs: input.timeoutMs ?? (input.connectTimeoutSeconds + 60) * 1_000,
    what: `ssh ${input.host.name}: ${input.what}`,
    hint: `Check that \`${input.sshPath} ${input.host.target}\` logs in without a prompt (key in the agent or identityFile), then retry.`,
  }).pipe(Effect.flatMap(outcome => Shell.requireSuccess(outcome, `ssh ${input.host.name}: ${input.what}`, input.failureHint)))

/** The ssh layer the host-driving adapters share. */
export const Ssh = { args, run }
