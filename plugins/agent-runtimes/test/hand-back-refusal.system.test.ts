import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { fleetEnroll, runWorker } from '@notrecode/fleet'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import type { Runtime } from '@notrecode/runtime'
import { runsGet } from '@notrecode/runs'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, Schedule, type Scope } from 'effect'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import { scratch, session } from './harness.ts'
import { hostedTestFleetPlugin } from '@notrecode/fleet/testing'

/**
 * A real worker over a loopback WebSocket, a real snapshot and real `node` processes, plus a gated CLI that waits for this
 * test to change the workspace mid-turn: the deadline bounds a hung run, it asserts nothing about speed.
 */
const deadline = 30_000

/**
 * The CLI this test runs instead of `fake-cli.mjs`: the same stream JSON, but it can hold its own edits until the
 * coordinator's copy of the same path has changed, and it counts the runs it started in `<gate>/spawns`. It writes
 * nothing to the repository — the test materializes it in its scratch directory.
 */
const gatedCli = `const fs = process.getBuiltinModule('fs')
const gate = process.env.HAND_BACK_GATE ?? '.'
const write = line => process.stdout.write(\`\${JSON.stringify(line)}\\n\`)
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const awaitFile = (name, budget) => {
  for (let waited = 0; waited <= budget; waited += 20) {
    if (fs.existsSync(\`\${gate}/\${name}\`)) return true
    pause(20)
  }
  return false
}
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  input += chunk
})
process.stdin.on('end', () => {
  const prompt = input
    .split('\\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line))
    .flatMap(line => (Array.isArray(line.message?.content) ? line.message.content : []))
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\\n')
  // One line per run this CLI started: a refused hand-back must never spawn a second turn to replace it.
  fs.appendFileSync(\`\${gate}/spawns\`, 'run\\n')
  if (prompt.includes('gated-turn')) {
    fs.appendFileSync('README.md', 'appended on the worker\\n')
    fs.appendFileSync(\`\${gate}/edited\`, 'edited\\n')
    if (!awaitFile('go', 20_000)) {
      process.exitCode = 9
      return
    }
  }
  if (prompt.includes('writes-many-files')) {
    fs.mkdirSync('bulk', { recursive: true })
    for (let index = 0; index < 202; index += 1) fs.writeFileSync(\`bulk/\${String(index).padStart(3, '0')}.txt\`, \`bulk \${index}\\n\`)
  }
  write({ type: 'system', subtype: 'init', session_id: 'sess-hand-back', model: 'claude-sonnet-4-5' })
  write({ type: 'assistant', session_id: 'sess-hand-back', message: { content: [{ type: 'text', text: \`prompt:\${prompt}\` }] } })
  write({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 'sess-hand-back', total_cost_usd: 0.001, usage: { input_tokens: 10, output_tokens: 5 } })
})
`

/** The content the gated CLI leaves in the snapshot's README.md: a turn whose edit lands here was handed back in full. */
const workerReadme = '# fixture\nappended on the worker\n'
/** What this side writes meanwhile: different from the CLI's own content, so the path is a conflict, not the same edit. */
const conflictedReadme = '# fixture\nchanged here while the turn ran\n'

/** A stand-in ai-accounts: every turn leases an account whose CLI profile lives on worker `w1`. */
const accountOnWorker = (gate: string) =>
  definePlugin({
    id: 'test-account-on-worker',
    version: '1.0.0',
    operations: [agentExternalAccount],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'account-on-worker',
        strength: 'normal',
        // The worker applies this environment to the CLI it spawns, so the gated CLI can find the gate directory.
        run: () => Effect.succeed({ account: 'claude-w1', environment: { CLAUDE_CONFIG_DIR: `${gate}/profile`, HAND_BACK_GATE: gate }, host: 'w1' }),
      }),
    ]),
  })

/** Provides a plugin's setup services from the test entry point, as the real CLI does at boot. */
const withSpawner = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom, NodeSocket.layerWebSocketConstructor)

const live = (name: string, test: () => Effect.Effect<void, unknown, Scope.Scope | NodeServices.NodeServices>, timeout: number) =>
  it.live(name, () => Effect.scoped(test()).pipe(Effect.provide(platformLayer)), timeout)

type Scratch = Awaited<Effect.Success<typeof scratch>>

/** Waits on a file the gated CLI writes, rather than on a fixed delay. */
const awaitPath = (file: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap(fs => fs.exists(file)),
    Effect.repeat({ until: (found: boolean) => found, schedule: Schedule.spaced('20 millis') }),
    Effect.timeout('20 seconds'),
  )

/**
 * A runtime hosting the fleet coordinator, a leased account on `w1`, a real worker joined to that coordinator, and the
 * gated CLI as the binary of the Claude Code runtime: the turn's `workspace` is `dirs.workspace` here, and the gate
 * directory sits beside it, outside the snapshot.
 */
const withGatedWorker = (use: (dirs: Scratch, gate: string) => Effect.Effect<void, unknown, Kernel | Runtime | NodeServices.NodeServices>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const root = path.dirname(dirs.workspace)
    const gate = path.join(root, 'gate')
    yield* fs.makeDirectory(gate, { recursive: true })
    const cli = path.join(root, 'gated-cli.mjs')
    yield* fs.writeFileString(cli, gatedCli)
    yield* fs.writeFileString(path.join(dirs.workspace, 'README.md'), '# fixture\n')
    yield* session(
      {
        ...dirs,
        fakeCli: cli,
        mode: 'claude',
        plugins: [withSpawner(hostedTestFleetPlugin({ listen: { host: '127.0.0.1', port: 0 } }), NodeServices.layer), accountOnWorker(gate)],
      },
      use(dirs, gate),
    )
  })

const joinWorker = (home: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const path = yield* Path.Path
    const enrollment = yield* kernel.invoke(fleetEnroll, {})
    const joined = yield* Deferred.make<void>()
    // Detached on purpose: the worker outlives this helper's scope and the test interrupts it once it is done.
    const fiber = yield* Effect.forkDetach(
      Effect.scoped(
        runWorker({
          url: enrollment.url,
          token: enrollment.token,
          workerId: 'w1',
          homeDirectory: path.join(home, 'worker'),
          onJoined: Deferred.succeed(joined, undefined),
        }),
      ).pipe(Effect.provide(platformLayer)),
    )
    yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))

    return fiber
  })

/** One turn on the worker, started without waiting: `meanwhile` acts on the coordinator while its CLI runs. */
const turn = (input: { readonly gate: string; readonly prompt: string; readonly meanwhile?: Effect.Effect<void, unknown, FileSystem.FileSystem> }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'hand back' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: input.prompt }] })
    const running = yield* Effect.forkChild(kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true }))
    if (input.meanwhile !== undefined) yield* input.meanwhile
    const started = yield* Fiber.join(running)
    const detail = yield* kernel.invoke(runsGet, { runId: started.runId })

    return { started, reason: detail.reason ?? '' }
  })

describe.concurrent('a remote turn hands its edits back in full or not at all', () => {
  live(
    'a turn whose edit conflicts with this workspace fails, keeps these bytes and starts no second turn',
    () =>
      withGatedWorker((dirs, gate) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const worker = yield* joinWorker(dirs.home)
          yield* Effect.gen(function* () {
            const ran = yield* turn({
              gate,
              prompt: 'gated-turn',
              meanwhile: Effect.gen(function* () {
                // The CLI has edited its own copy of README.md and waits: this side changes the same path meanwhile.
                yield* awaitPath(`${gate}/edited`)
                yield* fs.writeFileString(path.join(dirs.workspace, 'README.md'), conflictedReadme)
                yield* fs.writeFileString(`${gate}/go`, 'go\n')
              }),
            })
            assert.strictEqual(ran.started.state, 'failed', `a partial hand-back is not a completed turn: ${ran.reason}`)
            assert.include(ran.reason, 'w1', 'the failure names the worker that could not hand its edits back')
            assert.include(ran.reason, 'README.md', 'the failure names the path that conflicted')
            // They bytes here stay: the conflicting path is never overwritten, and neither is the turn retried.
            assert.strictEqual(yield* fs.readFileString(path.join(dirs.workspace, 'README.md')), conflictedReadme)
            const spawns = (yield* fs.readFileString(`${gate}/spawns`)).trim().split('\n')
            assert.strictEqual(spawns.length, 1, 'a refused hand-back spawns no second turn')
          }).pipe(Effect.ensuring(Fiber.interrupt(worker)))
        }),
      ),
    deadline,
  )

  live(
    'a turn whose edit manifest the worker truncated fails instead of completing',
    () =>
      withGatedWorker((dirs, gate) =>
        Effect.gen(function* () {
          const worker = yield* joinWorker(dirs.home)
          yield* Effect.gen(function* () {
            const ran = yield* turn({ gate, prompt: 'writes-many-files' })
            assert.strictEqual(ran.started.state, 'failed', `a cut edit manifest is not a completed turn: ${ran.reason}`)
            assert.include(ran.reason, 'w1')
            assert.include(ran.reason, 'size cap')
            const spawns = (yield* FileSystem.FileSystem.pipe(Effect.flatMap(fs => fs.readFileString(`${gate}/spawns`)))).trim().split('\n')
            assert.strictEqual(spawns.length, 1, 'a refused hand-back spawns no second turn')
          }).pipe(Effect.ensuring(Fiber.interrupt(worker)))
        }),
      ),
    deadline,
  )

  live(
    'a turn whose edit this workspace already had, and one that changed nothing, still complete',
    () =>
      withGatedWorker((dirs, gate) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const worker = yield* joinWorker(dirs.home)
          yield* Effect.gen(function* () {
            // The same edit on both sides is not a conflict: nothing is left to apply, and the turn still completed.
            const same = yield* turn({
              gate,
              prompt: 'gated-turn',
              meanwhile: Effect.gen(function* () {
                yield* awaitPath(`${gate}/edited`)
                yield* fs.writeFileString(path.join(dirs.workspace, 'README.md'), workerReadme)
                yield* fs.writeFileString(`${gate}/go`, 'go\n')
              }),
            })
            assert.strictEqual(same.started.state, 'completed', same.reason)
            assert.strictEqual(yield* fs.readFileString(path.join(dirs.workspace, 'README.md')), workerReadme)
            // A turn that changed nothing has no patch to hand back, and that is a completed turn, not a missing receipt.
            const quiet = yield* turn({ gate, prompt: 'read the readme' })
            assert.strictEqual(quiet.started.state, 'completed', quiet.reason)
          }).pipe(Effect.ensuring(Fiber.interrupt(worker)))
        }),
      ),
    deadline,
  )
})
