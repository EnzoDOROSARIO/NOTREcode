import { cliErrors } from './errors.ts'
import { secretVariable } from '@notrecode/runtime-contracts/secrets'
import { Effect, Schema, Stdio, Stream } from 'effect'

/** What stdin holds: `{"<ALIAS>":"<value>"}`, one entry per secret. */
const Handed = Schema.fromJsonString(Schema.Record(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/u)), Schema.NonEmptyString))

/** One message for every malformed input: a decode error would quote what it read, which may be a key. */
const unreadable = cliErrors.failure(
  '--secrets-stdin reads one JSON object of secrets from stdin, and stdin held something else',
  'Pipe `{"<ALIAS>":"<value>"}` into `notre --secrets-stdin <command>`: the command then resolves `secret:<ALIAS>` to that value.',
  'invalid_value',
)

/**
 * `notre --secrets-stdin <command>`: the secrets this one command may use, as the variables its resolver reads. A process
 * that starts `notre` hands over a key this way and not in the environment, because every program of the same user can read
 * the environment of a running process, the shell of the agent inside it included. They stay in this process's memory.
 */
export const secretsFromStdin = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const text = yield* Stream.mkString(Stream.decodeText(stdio.stdin)).pipe(Effect.mapError(() => unreadable))
  // Strict, or a secret under a name no reference can spell is dropped and the command runs without it.
  const secrets = yield* Schema.decodeEffect(Handed, { onExcessProperty: 'error' })(text).pipe(Effect.mapError(() => unreadable))

  return Object.fromEntries(Object.entries(secrets).map(([alias, value]) => [secretVariable(alias, {}), value]))
})

/** Stdin was read for the secrets, so a command that reads its input there finds it empty instead of waiting for more. */
export const withoutStdin = <A, E, R>(command: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Effect.service(Stdio.Stdio), stdio => Effect.provideService(command, Stdio.Stdio, { ...stdio, stdin: Stream.empty }))
