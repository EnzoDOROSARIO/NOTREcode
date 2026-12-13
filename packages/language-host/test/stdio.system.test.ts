import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it, layer } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Context, Effect, Fiber, FileSystem, Layer, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { makeLanguageHost } from '../src/index.ts'
import { demo, exampleSpec, exists, hostPlatform, noGrant, outcomeOf, platform, serve, tagOf } from './harness.ts'

const python = '/usr/bin/python3'
const hasPython = await Effect.runPromise(exists(python).pipe(Effect.provide(platform)))

/**
 * GO_BINARY or a usual install path names it; CI's sandbox job sets it, so the Go example never skips there. Ubuntu's
 * `apt install golang-go` is `/usr/bin/go`, which no other path here covers.
 */
const goCandidates = [globalThis.process.env.GO_BINARY ?? '', '/usr/bin/go', '/usr/local/go/bin/go', '/opt/homebrew/bin/go', '/usr/local/bin/go'].filter(
  Boolean,
)
const goBinary = await Effect.runPromise(
  Effect.findFirst(goCandidates, candidate => exists(candidate)).pipe(
    Effect.map(found => (found._tag === 'Some' ? found.value : undefined)),
    Effect.provide(platform),
  ),
)

const textTools = (grant = noGrant) =>
  exampleSpec({ id: 'text-tools', version: '1.0.0', kind: 'stdio', directory: 'python', entry: ['python3', 'text_tools.py'], grant })

class Served extends Context.Service<Served, { readonly text: KernelShape; readonly probe: KernelShape; readonly scratch: string; readonly port: number }>()(
  'language-host/test/Served',
) {}

/** One process per plugin, shared by the file: a Python start costs ~0.5 s here, mostly exec, not interpreter work. */
const served = Layer.effect(
  Served,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const scratch = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-stdio-' }))
    const writable = path.join(scratch, 'granted')
    yield* fs.makeDirectory(writable)
    const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
    yield* Effect.forkScoped(server.run(() => Effect.void))
    const port = server.address._tag === 'InetAddressV4' ? server.address.port : 0
    const fixtures = yield* Effect.orDie(path.fromFileUrl(new URL('./fixtures', import.meta.url)))
    const [text, probe] = yield* Effect.all(
      [
        Effect.map(serve(yield* textTools({ ...noGrant, operations: ['demo.*'] })), each => each.kernel),
        Effect.map(
          serve({ id: 'probe', version: '1.0.0', kind: 'stdio', root: fixtures, entry: ['python3', 'probe.py'], grant: { ...noGrant, write: [writable] } }),
          each => each.kernel,
        ),
      ],
      { concurrency: 'unbounded' },
    )

    return { text, probe, scratch, port }
  }),
).pipe(Layer.provideMerge(platform))

describe.skipIf(!hasPython)('stdio plugins: Python (/usr/bin/python3)', () => {
  layer(served, { timeout: '20 seconds' })(it => {
    it.effect('typed operations from JSON Schema: a valid call runs in Python, an invalid one never reaches it', () =>
      Effect.gen(function* () {
        const { text } = yield* Served
        assert.deepStrictEqual(yield* text.invokeEncoded('text.wordcount', { text: 'one two three' }), { words: 3, characters: 13 })
        const invalid = outcomeOf(yield* Effect.exit(text.invokeEncoded('text.wordcount', { text: 3 })))
        assert.strictEqual(tagOf(invalid), 'InvalidInput')
      }),
    )

    it.effect('a typed error with its hint round-trips; an admit guard in Python denies', () =>
      Effect.gen(function* () {
        const { text } = yield* Served
        const empty = outcomeOf(yield* Effect.exit(text.invokeEncoded('text.wordcount', { text: '  ' })))
        assert.deepStrictEqual(empty._tag === 'Failure' ? empty.error : empty, { _tag: 'EmptyText', hint: 'Pass a text with at least one word.' })
        const denied = outcomeOf(yield* Effect.exit(text.invokeEncoded('text.wordcount', { text: 'my password' })))
        assert.strictEqual(tagOf(denied), 'OperationDenied')
      }),
    )

    it.effect('a value that breaks the output contract is a defect of the plugin, never a malformed value', () =>
      Effect.gen(function* () {
        const { text } = yield* Served
        const broken = outcomeOf(yield* Effect.exit(text.invokeEncoded('text.wordcount', { text: 'wrong shape' })))
        assert.strictEqual(broken._tag, 'Defect')
        assert.include(broken._tag === 'Defect' ? broken.message : '', 'contract rejects')
      }),
    )

    it.effect('Python calls the kernel back as the same caller, for granted operations', () =>
      Effect.gen(function* () {
        const { text } = yield* Served
        assert.deepStrictEqual(yield* text.invokeEncoded('text.greet', {}), { greeting: 'hello Ada from Python' })
      }),
    )

    it.effect('calls run concurrently: a held call does not block the next one', () =>
      Effect.gen(function* () {
        const { probe } = yield* Served
        const held = yield* Effect.forkChild(probe.invokeEncoded('probe.hold', {}))
        assert.strictEqual(yield* probe.invokeEncoded('probe.release', {}), 'ok')
        assert.strictEqual(yield* Fiber.join(held), 'released')
      }),
    )

    it.effect('the OS confines it to its grant: no network, no writes outside granted paths, no child processes (macOS sandbox-exec)', () =>
      Effect.gen(function* () {
        if ((yield* hostPlatform) !== 'darwin') return
        const { probe, scratch, port } = yield* Served
        const path = yield* Path.Path
        assert.strictEqual(yield* probe.invokeEncoded('probe.write', { path: path.join(scratch, 'granted', 'ok.txt') }), 'written')
        assert.match(String(yield* probe.invokeEncoded('probe.write', { path: path.join(scratch, 'outside.txt') })), /^denied: (1|13)$/u)
        assert.match(String(yield* probe.invokeEncoded('probe.connect', { port })), /^denied: (1|13)$/u)
        assert.match(String(yield* probe.invokeEncoded('probe.spawn', {})), /^denied: /u)
      }),
    )
  })

  it.live(
    'a crash fails its calls with the reason; the kernel keeps serving, and a reload starts a new process',
    () =>
      Effect.gen(function* () {
        const host = yield* makeLanguageHost()
        const plugin = host.plugin(yield* textTools())
        const kernel = yield* makeKernel([demo, plugin])
        const crashed = outcomeOf(yield* Effect.exit(kernel.invokeEncoded('text.wordcount', { text: 'crash now' })))
        assert.strictEqual(crashed._tag, 'Defect')
        assert.include(crashed._tag === 'Defect' ? crashed.message : '', 'exited with code 3')
        assert.strictEqual(yield* kernel.invokeEncoded('demo.name', {}), 'Ada')
        yield* kernel.reload([demo, host.plugin(yield* textTools())])
        assert.deepStrictEqual(yield* kernel.invokeEncoded('text.wordcount', { text: 'back again' }), { words: 2, characters: 10 })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two Python starts (~0.5 s each on this machine).
    10_000,
  )
})

describe.skipIf(goBinary === undefined)(`stdio plugins: Go (${goBinary ?? 'no go binary; set GO_BINARY'})`, () => {
  it.live(
    'a Go program built from the example serves its typed operation',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const source = path.join(yield* Effect.orDie(path.fromFileUrl(new URL('../examples', import.meta.url))), 'go')
        const out = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-go-' })
        const binary = path.join(out, 'hash-tools')
        const exit = yield* spawner.exitCode(ChildProcess.make(goBinary ?? 'go', ['build', '-o', binary, '.'], { cwd: source, extendEnv: true }))
        assert.strictEqual(exit, 0)
        const { kernel } = yield* serve({ id: 'hash-tools', version: '1.0.0', kind: 'stdio', root: out, entry: ['./hash-tools'], grant: noGrant })
        assert.deepStrictEqual(yield* kernel.invokeEncoded('hash.sha256', { text: 'abc' }), {
          hex: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
        })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // `go build` of the example: a few seconds with a cold build cache.
    60_000,
  )
})
