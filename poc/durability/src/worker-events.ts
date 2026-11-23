import { Console, Effect, Schema, Stdio, Stream } from 'effect'

/** One observable step, printed as a JSON line by a worker; also the shape of a worker command. */
export type WorkerMessage = Record<string, unknown>

/** Receives one event per observable step: a worker prints it as a JSON line, a test collects it. */
export type Emit = (event: WorkerMessage) => Effect.Effect<void>

/** `Effect.never` holds no timer, so Node would exit on its own before the test's SIGKILL lands. */
export const hang = Effect.andThen(Effect.sleep('1 hour'), Effect.die('crash point was not killed'))

/** A command field the JSON line may omit. */
export const withDefault = <S extends Schema.Top>(schema: S, value: S['Encoded']) => schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)))

/**
 * Worker loop: one JSON command per stdin line, all commands run concurrently, every event is printed
 * as a JSON line tagged with its command id. Returns once stdin ends and every command settled.
 */
export const serveCommands = <A extends { readonly id: string }, I, E, R>(options: {
  readonly schema: Schema.Codec<A, I>
  readonly handle: (command: A, emit: Emit) => Effect.Effect<void, E, R>
}) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(options.schema))
    yield* stdio.stdin.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(line => line.trim().length > 0),
      Stream.mapEffect(line => decode(line)),
      Stream.mapEffect(command => options.handle(command, event => Console.log(JSON.stringify({ id: command.id, ...event }))), { concurrency: 'unbounded' }),
      Stream.runDrain,
    )
  })
