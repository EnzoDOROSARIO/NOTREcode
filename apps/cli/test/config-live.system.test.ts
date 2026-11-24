import { NodeServices } from '@effect/platform-node'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { configResolve, runtimeInfo } from '@maocode/runtime'
import { threadsCreate } from '@maocode/threads/contracts'
import { connect } from '@maocode/transport/client'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { recordOutput, runCliIn } from './harness.ts'

/**
 * Proof for live configuration: a running `mao serve` (its own process) applies what a separate one-shot
 * `mao config set` writes, without a restart, and says which settings wait for one.
 */
describe('mao config against a running mao serve', () => {
  it.live(
    'a set applies to the running server live: approvals, a built-in switch, a thread value; a restart-only key is reported',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const home = path.join(import.meta.dirname, '..', '.runtime', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(home, { recursive: true })))
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.writeFileString(
          path.join(home, 'config.json'),
          JSON.stringify({ server: { tokens: [{ token: 'secret:T', participant: { id: 'alice', kind: 'human' } }] } }),
        )
        const child = yield* spawner.spawn(
          ChildProcess.make('node', [path.join(import.meta.dirname, '..', 'src', 'main.ts'), 'serve', '--port', '0'], {
            env: { MAOCODE_HOME: home, MAOCODE_PROJECT: home, MAOCODE_SECRET_T: 'token' },
            extendEnv: true,
            killSignal: 'SIGKILL',
          }),
        )
        const wsUrl = yield* Deferred.make<string>()
        yield* Effect.forkScoped(
          child.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.runForEach(line => (line.startsWith('ws://') ? Deferred.succeed(wsUrl, line) : Effect.void)),
          ),
        )
        const client = yield* connect(yield* Deferred.await(wsUrl), { token: 'token' })
        const transcript: Array<string> = []
        const note = (text: string) => transcript.push(`# ${text}`)
        const mao = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* runCliIn({ home, project: home, args })
            transcript.push(`$ mao ${args.join(' ')}\n${result.output.trimEnd()}`)
            assert.isTrue(result.success, result.output)
            return result
          })
        /** Waits for the server's next generation (the watcher applied the edit), then reads its info. */
        const nextGeneration = (after: number) =>
          client.generations.pipe(
            Stream.filter(info => info.id > after),
            Stream.runHead,
            Effect.timeout('10 seconds'),
            Effect.map(Option.getOrThrow),
          )
        const generationNow = Effect.map(Stream.runHead(client.generations), Option.getOrThrow)
        const show = (info: typeof runtimeInfo.output.Type) =>
          `server: approvals=${info.approvals} builtins=[${info.plugins.builtin.join(',')}] pendingRestart=[${info.pendingRestart.map(each => each.key).join(',')}]`

        const before = yield* client.invoke(runtimeInfo, {})
        note(`mao serve is running (pid ${child.pid}); every check below asks that same process over its WebSocket.`)
        transcript.push(show(before))
        assert.strictEqual(before.approvals, 'ask')
        assert.include(before.plugins.builtin, 'inbox')

        let generation = (yield* generationNow).id
        yield* mao(['config', 'set', 'approvals.mode', 'auto-edit'])
        generation = (yield* nextGeneration(generation)).id
        const approvals = yield* client.invoke(runtimeInfo, {})
        transcript.push(`${show(approvals)}  (generation ${generation}, no restart)`)
        assert.strictEqual(approvals.approvals, 'auto-edit')

        yield* mao(['config', 'set', 'inbox.enabled', 'false'])
        generation = (yield* nextGeneration(generation)).id
        const disabled = yield* client.invoke(runtimeInfo, {})
        transcript.push(`${show(disabled)}  (generation ${generation})`)
        assert.notInclude(disabled.plugins.builtin, 'inbox')

        yield* mao(['config', 'set', 'sqlite', 'elsewhere.sqlite'])
        generation = (yield* nextGeneration(generation)).id
        const pending = yield* client.invoke(runtimeInfo, {})
        transcript.push(`${show(pending)}\n  ${pending.pendingRestart.map(each => `${each.key}: ${each.reason}. ${each.hint}`).join('\n  ')}`)
        assert.deepStrictEqual(
          pending.pendingRestart.map(each => each.key),
          ['sqlite'],
        )
        assert.strictEqual(pending.sqlite, before.sqlite, 'the running database is untouched')

        const thread = yield* client.invoke(threadsCreate, { title: 'yolo' })
        const other = yield* client.invoke(threadsCreate, { title: 'careful' })
        yield* mao(['config', 'set', 'approvals.mode', 'full-access', '--thread', thread.id])
        const own = yield* client.invoke(configResolve, { key: 'approvals.mode', threadId: thread.id })
        const elsewhere = yield* client.invoke(configResolve, { key: 'approvals.mode', threadId: other.id })
        transcript.push(
          `server: config.resolve approvals.mode thread=yolo → ${own.value} (${own.source}); thread=careful → ${elsewhere.value} (${elsewhere.source})`,
        )
        assert.deepInclude(own, { value: 'full-access', source: 'thread' })
        assert.deepInclude(elsewhere, { value: 'auto-edit', source: 'installation' })
        note(`still pid ${child.pid}: nothing restarted`)

        yield* recordOutput({
          name: 'config-live',
          command: 'mao serve --port 0 (running) while another shell runs mao config set …',
          text: transcript.join('\n'),
          replace: [
            [home, '<home>'],
            [thread.id, '<yolo-thread>'],
            [String(child.pid), '<pid>'],
          ],
        })
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeSocket.layerWebSocketConstructor))),
    // One CLI server process from source (~1 s to start), four one-shot commands and three watched reloads.
    30_000,
  )
})
