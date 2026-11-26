import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { recordOutput, runCliIn, scratch, startCli } from './harness.ts'

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Started = Schema.fromJsonString(Schema.Struct({ runId: Schema.String }))
const Shown = Schema.fromJsonString(Schema.Struct({ state: Schema.String }))

describe('a generated mutation with `wait`: who keeps the run alive decides the default', () => {
  it.live(
    'in-process it waits for the run; with --remote it returns at once with the run id and `mao runs watch <id>`',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const script = path.join(dirs.root, 'turns.json')
        yield* fs.writeFileString(script, JSON.stringify([{ text: ['Done.'] }, { text: ['Done.'] }]))
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({
            plugins: { builtin: { backlog: { enabled: true } } },
            server: {
              tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }],
              // A real config that serves `backlog.start` also grants what that run kind starts: the runs-start gate
              // refuses a caller granted the start operation but not the operation the kind spends (`agent.run` here).
              expose: ['@default', 'backlog.start', 'agent.run'],
            },
          }),
        )
        const env = { MAOCODE_SECRET_ME: 'me-token', MAOCODE_SCRIPTED_MODEL: script }
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args, env })
        const create = (title: string) =>
          Effect.map(mao('backlog', 'create', '--title', title, '--json'), created => Schema.decodeUnknownSync(Created)(created.stdout).id)

        // In-process: the call waits, so the run it answers is already settled and no watch hint is printed.
        const local = yield* create('Started here')
        const here = yield* mao('backlog', 'start', local, '--json')
        assert.isTrue(here.success, here.output)
        const hereRun = Schema.decodeUnknownSync(Started)(here.stdout).runId
        assert.notInclude(here.stderr, 'mao runs watch')
        const settled = Schema.decodeUnknownSync(Shown)((yield* mao('runs', 'show', hereRun, '--json')).stdout)
        assert.notInclude(['pending', 'running'], settled.state)

        // --remote: `mao serve` owns the run; the command returns without waiting and says how to follow it.
        const server = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env })
        const url = yield* server.nextLine
        assert.match(url, /^http:\/\//u)
        const remote = yield* create('Started on the server')
        const there = yield* mao('backlog', 'start', remote, '--remote-url', url)
        assert.isTrue(there.success, there.output)
        const runId = /run (\S+) on thread/u.exec(there.stdout)?.[1] ?? ''
        assert.notStrictEqual(runId, '')
        assert.include(there.stderr, `the server keeps run ${runId} going: follow it with \`mao runs watch ${runId}\``)
        yield* recordOutput({
          name: 'remote-backlog-start',
          command: 'mao backlog start <item> --remote-url <url>',
          text: there.output,
          replace: [
            [url, '<url>'],
            [remote, '<item>'],
            [runId, '<run>'],
            [/on thread (\S+)/u.exec(there.stdout)?.[1] ?? '<thread>', '<thread>'],
          ],
        })
        // `--no-wait` is not needed: an explicit `--wait` still waits on the server.
        const waited = yield* mao('backlog', 'start', yield* create('Waited on the server'), '--remote-url', url, '--wait')
        assert.isTrue(waited.success, waited.output)
        assert.notInclude(waited.stderr, 'mao runs watch')
        yield* server.stop
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // `mao serve` and several full CLI profiles boot in this process (SQLite, every capability, the backlog).
    60_000,
  )
})
