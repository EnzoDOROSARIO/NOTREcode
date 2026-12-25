/**
 * The key holder: a process of its own that keeps keys and sends requests with them for programs that never see them.
 *
 *   node holder-main.ts serve  --state <folder> --socket <file> [--shared]
 *   node holder-main.ts add    --state <folder> --name TOKEN --origin https://api.example.com --method GET --path '/v1/*'
 *   node holder-main.ts remove --state <folder> --name TOKEN
 *   node holder-main.ts stop   --state <folder>
 *   node holder-main.ts resume --state <folder>
 *
 * `add` reads the key from standard input only: an argument or a variable shows in the process list. Meant to run as an
 * OS user of its own; under the agents' user a program there can open the folder itself.
 */
import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { Console, Effect, FileSystem, Layer, Option, Stdio, Stream } from 'effect'
import { Command, Flag } from 'effect/cli'
import { RpcSerialization, RpcServer } from 'effect/rpc'
import { makeHolder } from './holder.ts'
import { HolderCalls } from './protocol.ts'
import { KeyMethod } from './shapes.ts'
import { openState } from './state.ts'

const state = Flag.String('state').pipe(Flag.withDescription('The folder that holds the keys and the log; only this user may open it.'))
const name = Flag.String('name').pipe(Flag.withDescription('What the key is called: letters, digits and _.'))

const serve = Command.make(
  'serve',
  {
    state,
    socket: Flag.String('socket').pipe(Flag.withDescription('The socket file programs ask on.')),
    shared: Flag.Boolean('shared').pipe(
      Flag.withDescription('Programs of other users may ask too: each one that can enter the folder of the socket.'),
      Flag.withDefault(false),
    ),
  },
  Effect.fnUntraced(function* (flags) {
    const fs = yield* FileSystem.FileSystem
    const opened = yield* openState(flags.state)
    // A holder that was killed leaves its socket file, and nothing can listen on it again.
    const left = yield* Effect.option(fs.stat(flags.socket))
    if (Option.isSome(left) && left.value.type === 'Socket') yield* fs.remove(flags.socket)
    const calls = RpcServer.layer(HolderCalls, { disableTracing: true }).pipe(
      Layer.provide(HolderCalls.toLayer(makeHolder(opened))),
      Layer.provide(NodeHttpClient.layerUndici),
      Layer.provide(RpcServer.layerProtocolSocketServer),
      Layer.provide(RpcSerialization.layerNdjson),
      Layer.provide(NodeSocketServer.layer({ path: flags.socket })),
    )
    yield* Layer.build(calls)
    yield* fs.chmod(flags.socket, flags.shared ? 0o666 : 0o600)
    yield* Console.log('key holder ready')
    return yield* Effect.never
  }, Effect.scoped),
)

const add = Command.make(
  'add',
  {
    state,
    name,
    origin: Flag.String('origin').pipe(Flag.withDescription('The one place the key is sent to: https://api.example.com.')),
    methods: Flag.Literals('method', KeyMethod.literals).pipe(Flag.withDescription('A method the key allows; repeat it for more.'), Flag.atLeast(1)),
    paths: Flag.String('path').pipe(Flag.withDescription('A path the key allows, * for one segment; repeat it for more.'), Flag.atLeast(1)),
    perMinute: Flag.Int('per-minute').pipe(Flag.withDescription('How many requests a minute.'), Flag.withDefault(30)),
    header: Flag.String('header').pipe(Flag.withDescription('The header that carries the key.'), Flag.withDefault('authorization')),
    prefix: Flag.String('prefix').pipe(Flag.withDescription('The text before the key in that header.'), Flag.withDefault('Bearer ')),
  },
  Effect.fnUntraced(function* ({ state: folder, name: key, ...grant }) {
    const opened = yield* openState(folder)
    const value = (yield* (yield* Stdio.Stdio).stdin.pipe(Stream.decodeText(), Stream.mkString)).trim()
    yield* opened.add({ name: key, value, grant })
    yield* Console.log(`${key} added`)
  }),
)

const remove = Command.make('remove', { state, name }, flags =>
  Effect.flatMap(openState(flags.state), opened => opened.remove(flags.name)).pipe(Effect.andThen(Console.log(`${flags.name} removed`))),
)
const stop = Command.make('stop', { state }, flags =>
  Effect.flatMap(openState(flags.state), opened => opened.stop).pipe(Effect.andThen(Console.log('all use of keys is stopped'))),
)
const resume = Command.make('resume', { state }, flags =>
  Effect.flatMap(openState(flags.state), opened => opened.resume).pipe(Effect.andThen(Console.log('keys can be used again'))),
)

const command = Command.make('key-holder').pipe(Command.withSubcommands([serve, add, remove, stop, resume]))

if (import.meta.main) Command.run(command, { version: '0.0.0' }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
