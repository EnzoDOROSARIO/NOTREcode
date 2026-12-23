import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { Effect, FileSystem } from 'effect'
import { Socket } from 'effect/socket'
import type { Ended } from './run-program.ts'

/** What a shell script sends instead of starting `node <file> <args>`. */
export interface Call {
  readonly file: string
  readonly cwd: string
  readonly args: ReadonlyArray<string>
  readonly env: Record<string, string>
}

const parse = (text: string): (Call & { readonly dir: string }) | undefined => {
  const [count = '', dir = '', cwd = '', file = '', ...fields] = text.split('\0')
  const args = fields.slice(0, Number(count))
  const env = fields.slice(args.length)
  // The empty field that ends a call, then what follows its NUL.
  if (count === '' || args.length < Number(count) || env.length < 2 || env.at(-2) !== '') return undefined

  return {
    dir,
    cwd,
    file,
    args,
    env: Object.fromEntries(env.slice(0, -2).map(pair => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)] as const)),
  }
}

/**
 * Answers a stub script's Node commands on a loopback port, in the test's own process, until the scope closes. A call is
 * what a fresh start gets, each field ended by a NUL: the number of arguments, the folder for the answers, the working
 * folder, the file, the arguments, the environment, and an empty field. Its output goes to `<n>.out` and `<n>.err` in the
 * answers' folder, then `<n> <exit code>` comes back on the connection. Closing the connection ends the program.
 */
export const servePrograms = Effect.fn('stub-programs serve')(function* <E, R>(answer: (call: Call) => Effect.Effect<Ended, E, R>) {
  const fs = yield* FileSystem.FileSystem
  const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
  if (server.address._tag !== 'InetAddressV4') return yield* Effect.die(new Error('expected loopback IPv4'))
  let calls = 0

  const serve = Effect.fnUntraced(function* (socket: Socket.Socket) {
    const pull = yield* Socket.readerString(socket)
    const writer = yield* socket.writer
    let text = ''
    let call = parse(text)
    while (call === undefined) {
      text += (yield* pull).join('')
      call = parse(text)
    }
    const id = String((calls += 1))
    // A killed client closes the connection: its program ends too, as the process it stands for would.
    const gone = pull.pipe(Effect.forever, Effect.ignore, Effect.as(undefined))
    const ended = yield* Effect.raceFirst(answer(call), gone)
    if (ended === undefined) return
    yield* fs.writeFileString(`${call.dir}/${id}.out`, ended.stdout)
    yield* fs.writeFileString(`${call.dir}/${id}.err`, ended.stderr)
    yield* writer.write(`${id} ${String(ended.code)}\n`)
    // The client closes first.
    yield* pull.pipe(Effect.forever, Effect.ignore)
  })
  yield* Effect.forkScoped(server.run(socket => serve(socket).pipe(Effect.scoped, Effect.ignore)))

  return server.address.port
})
