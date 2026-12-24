import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { runsWatch } from '@notrecode/runs/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { Effect, FileSystem, Path, type Scope, Stream } from 'effect'
import * as Socket from 'effect/socket/Socket'
import { runCliIn, startCli } from '@notrecode/cli-testing'
import { scratch } from '@notrecode/cli-testing/scratch'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('a run started in `notre serve`, answered from a one-shot command', () => {
  live(
    '`notre runs approve` wakes a turn `notre serve` parked, on the same plugins (no PlanDrift without plugin files)',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const script = path.join(dirs.root, 'turns.json')
        yield* fs.writeFileString(
          script,
          JSON.stringify([{ toolCalls: [{ name: 'fs_write', params: { path: 'out.txt', content: 'hi\n' } }] }, { text: ['Wrote it.'] }]),
        )
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }], expose: ['@default', 'agent.run'] } }),
        )
        const env = { NOTRECODE_SECRET_ME: 'me-token', NOTRECODE_SCRIPTED_MODEL: script }
        // No plugin file anywhere: before the fix, `notre serve` pinned the plugin host and the one-shot command had none.
        const server = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env })
        let wsUrl = ''
        while (!wsUrl.startsWith('ws://')) wsUrl = yield* server.nextLine
        const client = yield* connect(wsUrl, { token: 'me-token' }).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))
        const thread = yield* client.invoke(threadsCreate, { title: 'parked in serve' })
        yield* client.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Write out.txt' }] })
        const parked = yield* client.invoke(agentRun, { threadId: thread.id, wait: true })
        assert.strictEqual(parked.state, 'waitingApproval')

        const approved = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['runs', 'approve', parked.runId, '--yes'], env })
        assert.isTrue(approved.success, approved.output)
        assert.strictEqual(yield* fs.readFileString(path.join(dirs.project, 'out.txt')), 'hi\n')
        yield* server.stop
      }),
    // `notre serve` and one more CLI runtime boot in this process (SQLite, every capability, the plugin host).
    20_000,
  )

  live(
    'a terminal whose plugin files differ answers it too: the server that parked the run goes on with it, on its own plugins',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const script = path.join(dirs.root, 'turns.json')
        yield* fs.writeFileString(
          script,
          JSON.stringify([{ toolCalls: [{ name: 'fs_write', params: { path: 'out.txt', content: 'hi\n' } }] }, { text: ['Wrote it.'] }]),
        )
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }], expose: ['@default', 'agent.run'] } }),
        )
        const env = { NOTRECODE_SECRET_ME: 'me-token', NOTRECODE_SCRIPTED_MODEL: script }
        const server = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env })
        let wsUrl = ''
        while (!wsUrl.startsWith('ws://')) wsUrl = yield* server.nextLine
        const client = yield* connect(wsUrl, { token: 'me-token' }).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))
        const thread = yield* client.invoke(threadsCreate, { title: 'parked in serve' })
        yield* client.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Write out.txt' }] })
        const parked = yield* client.invoke(agentRun, { threadId: thread.id, wait: true })
        assert.strictEqual(parked.state, 'waitingApproval')

        // Another terminal without NOTRECODE_SCRIPTED_MODEL loads a different plugin set: it could not drive this run, and
        // need not. A run no live server can continue is refused instead (plugins/runs/test/short-command.test.ts).
        const foreign = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['runs', 'approve', parked.runId, '--yes'],
          env: { NOTRECODE_SECRET_ME: 'me-token' },
        })
        assert.isTrue(foreign.success, foreign.output)
        yield* client.stream(runsWatch, { runId: parked.runId }).pipe(
          Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
          Stream.runHead,
        )
        assert.strictEqual(yield* fs.readFileString(path.join(dirs.project, 'out.txt')), 'hi\n')
        yield* server.stop
      }),
    // `notre serve` and one more CLI runtime in this process (SQLite, every capability, the plugin host).
    30_000,
  )

  live(
    'once the server is stopped, `notre runs approve` runs the turn to its end itself',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const script = path.join(dirs.root, 'turns.json')
        yield* fs.writeFileString(
          script,
          JSON.stringify([{ toolCalls: [{ name: 'fs_write', params: { path: 'out.txt', content: 'hi\n' } }] }, { text: ['Wrote it.'] }]),
        )
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }], expose: ['@default', 'agent.run'] } }),
        )
        const env = { NOTRECODE_SECRET_ME: 'me-token', NOTRECODE_SCRIPTED_MODEL: script }
        const server = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env })
        let wsUrl = ''
        while (!wsUrl.startsWith('ws://')) wsUrl = yield* server.nextLine
        const client = yield* connect(wsUrl, { token: 'me-token' }).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))
        const thread = yield* client.invoke(threadsCreate, { title: 'parked in serve' })
        yield* client.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Write out.txt' }] })
        const parked = yield* client.invoke(agentRun, { threadId: thread.id, wait: true })
        assert.strictEqual(parked.state, 'waitingApproval')

        yield* server.stop
        // The scripted model counts its turns in memory: a new process starts the script over, so it gets the turn that is left.
        yield* fs.writeFileString(script, JSON.stringify([{ text: ['Wrote it.'] }]))
        const approved = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['runs', 'approve', parked.runId, '--yes'], env })
        assert.isTrue(approved.success, approved.output)
        assert.strictEqual(yield* fs.readFileString(path.join(dirs.project, 'out.txt')), 'hi\n')
        const shown = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['runs', 'show', parked.runId], env })
        assert.include(shown.output, 'completed')
      }),
    // `notre serve` and one more CLI runtime in this process (SQLite, every capability, the plugin host).
    30_000,
  )
})
