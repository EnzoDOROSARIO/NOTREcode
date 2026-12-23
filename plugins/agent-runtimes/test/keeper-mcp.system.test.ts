import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, Schedule } from 'effect'
import { McpClient, McpProtocol } from 'effect/ai'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { KeeperClient } from '../src/keeper/client.ts'

/**
 * A session's tools across a server that is killed, with real processes: a keeper whose CLI (`/bin/sh`) prints the MCP
 * address it was given, and a server process on the same home that is killed with SIGKILL and started again on another port.
 */

const program = `${import.meta.dirname}/fixtures/mcp-server.ts`

const installation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'keeper-mcp-' })
  const served = path.join(home, 'servers', 'served.json')
  yield* fs.makeDirectory(path.dirname(served))
  yield* fs.makeDirectory(path.join(home, 'secrets'))
  yield* fs.writeFileString(path.join(home, 'secrets', 'SERVER_OWNER'), 'test-token-owner')

  const server = Effect.gen(function* () {
    yield* fs.remove(served, { force: true })
    const child = yield* spawner.spawn(
      ChildProcess.make(host.execPath, [program], { env: { TEST_HOME: home }, extendEnv: true, stdout: 'ignore', stderr: 'inherit' }),
    )
    yield* fs.exists(served).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: ready => ready }))

    return { pid: child.pid, kill: Effect.ignore(child.kill({ killSignal: 'SIGKILL' })) }
  })

  /** A session under a keeper, connected the way its CLI would: with the address the keeper put in the CLI's arguments. */
  const session = (runId: string) =>
    Effect.gen(function* () {
      const launched = 'http://127.0.0.1:1/mcp'
      const record = yield* KeeperClient.start(spawner, {
        home,
        runId,
        binary: '/bin/sh',
        args: ['-c', 'echo "$0"; exec sleep 600', launched],
        cwd: home,
        env: { PATH: '/usr/bin:/bin' },
        owner: { home, pid: host.pid },
        mcp: launched,
        attachTimeoutMs: 60_000,
        listenTimeoutMs: 30_000,
        cleanup: [],
        account: null,
        session: null,
      })
      yield* Effect.addFinalizer(() => host.signal({ pid: record.pid, signal: 'SIGKILL' }).pipe(Effect.ignore))
      let cli: number | null = null
      const printed = yield* Deferred.make<string>()
      yield* KeeperClient.attach({
        record,
        authorize: Effect.void,
        launch: { input: null, end: true },
        onAttached: attached =>
          Effect.sync(() => {
            cli = attached.childPid
          }),
        onLine: line => Deferred.succeed(printed, line.text),
      }).pipe(Effect.scoped, Effect.ignore, Effect.forkScoped)
      yield* Effect.addFinalizer(() => (cli === null ? Effect.void : host.signalGroup({ pid: cli, signal: 'SIGKILL' }).pipe(Effect.ignore)))
      const url = yield* Deferred.await(printed)
      assert.notStrictEqual(url, launched)

      const client = yield* McpClient.make({ name: 'claude-code', version: '0' }).pipe(
        Effect.provideServiceEffect(
          McpClient.Transport,
          McpClient.http({ url, protocol: McpProtocol.v2026_07_28, headers: { authorization: 'Bearer test-token-owner' } }),
        ),
      )
      const tools = yield* client.listTools()

      const call = (name: string) =>
        Effect.gen(function* () {
          const tool = tools.find(each => each.name === name)
          if (tool === undefined) return yield* Effect.die(`${name} is not listed`)
          const result = yield* client.callTool({ tool })

          return { isError: result.isError === true, text: result.content.map(part => (part.type === 'text' ? part.text : '')).join('') }
        })
      return { tools, call }
    })

  const hold = path.join(home, 'hold')
  /** How many calls ran on any server so far. */
  const ran = (ledger: 'reads' | 'writes') =>
    fs.readFileString(path.join(home, ledger)).pipe(
      Effect.map(text => text.trim().split('\n').length),
      Effect.orElseSucceed(() => 0),
    )
  return { fs, hold, ran, server, session }
})

describe('a session keeps its NOTREcode tools while the server is away', () => {
  it.live(
    'calls wait for the next server, a write in flight happens once, and a session born in between has its tools',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        const first = yield* home.server
        const session = yield* home.session('run-before')
        assert.strictEqual((yield* session.call('journal.read')).text, `"read by ${first.pid}"`)

        yield* home.fs.writeFileString(home.hold, '')
        const cut = yield* Effect.forkChild(session.call('journal.write'))
        const cutRead = yield* Effect.forkChild(session.call('journal.read'))
        yield* home.ran('writes').pipe(Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: count => count === 1 }))
        yield* home.ran('reads').pipe(Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: count => count === 2 }))
        yield* first.kill
        yield* home.fs.remove(home.hold)
        const lost = yield* Fiber.join(cut)
        assert.isTrue(lost.isError)
        assert.include(lost.text, 'It was not sent again')

        const born = yield* home.session('run-between')
        assert.includeMembers(
          born.tools.map(tool => tool.name),
          ['journal.read', 'journal.write'],
        )
        const [read, written, second] = yield* Effect.all([session.call('journal.read'), born.call('journal.write'), home.server], {
          concurrency: 'unbounded',
        })
        assert.notStrictEqual(second.pid, first.pid)
        assert.strictEqual(read.text, `"read by ${second.pid}"`)
        assert.strictEqual((yield* Fiber.join(cutRead)).text, read.text, 'a read in flight is asked again')
        assert.deepStrictEqual(written, { isError: false, text: '"written"' })
        assert.strictEqual(yield* home.ran('writes'), 2, 'the cut write once, the waiting one once')
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, NodeHttpClient.layerNodeHttpOptions({ keepAlive: false })))),
    // Two servers and two keepers start as node processes from source: seconds each on a loaded machine.
    60_000,
  )
})
