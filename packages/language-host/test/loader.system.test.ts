import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { makeKernel } from '@notrecode/kernel/kernel'
import { makePluginHost } from '@notrecode/plugin-host'
import { Effect, FileSystem, Path, Schedule } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { makeLanguageHost, type PolyglotSpec } from '../src/index.ts'
import { demo, exists, noGrant, platform } from './harness.ts'

const hasPython = await Effect.runPromise(exists('/usr/bin/python3').pipe(Effect.provide(platform)))

/** What the plugin manager writes for an installed plugin of `kind` stdio, wasm or lua: data only, no import. */
const shim = (spec: PolyglotSpec) => `export const polyglot = ${JSON.stringify(spec)}\n`

describe.skipIf(!hasPython)('the plugin host loads polyglot plugin files', () => {
  it.live(
    'stdio, WASM and Lua plugins load from data-only files, serve, and a reload stops the retired process',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const work = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-polyglot-' })
        const installed = path.join(work, 'installed')
        yield* fs.makeDirectory(installed)
        const examples = yield* Effect.orDie(path.fromFileUrl(new URL('../examples', import.meta.url)))
        const fixtures = yield* Effect.orDie(path.fromFileUrl(new URL('./fixtures', import.meta.url)))
        const relative = (directory: string) => path.relative(installed, directory)
        const write = (name: string, spec: PolyglotSpec) => fs.writeFileString(path.join(installed, `${name}.plugin.ts`), shim(spec))
        const probe = (version: string): PolyglotSpec => ({
          id: 'probe',
          version,
          kind: 'stdio',
          root: relative(fixtures),
          entry: ['python3', 'probe.py'],
          grant: noGrant,
        })
        yield* write('probe', probe('1.0.0'))
        yield* write('lua-tags', {
          id: 'lua-tags',
          version: '1.0.0',
          kind: 'lua',
          root: relative(path.join(examples, 'lua')),
          entry: ['tags.lua'],
          grant: noGrant,
        })
        yield* write('wasm-text', {
          id: 'wasm-text',
          version: '1.0.0',
          kind: 'wasm',
          root: relative(path.join(examples, 'wasm')),
          entry: ['text.wasm'],
          grant: { ...noGrant, operations: ['demo.name'] },
        })

        const languages = yield* makeLanguageHost()
        const kernel = yield* makeKernel([demo])
        const plugins = yield* makePluginHost({
          kernel,
          base: [demo],
          sources: [{ name: 'installed', directory: installed }],
          historyDirectory: path.join(work, 'history'),
          loaders: [languages.loader],
        }).pipe(Effect.provide(Digest.layerWebCrypto))
        const first = yield* plugins.reload
        assert.strictEqual(first._tag, 'Reloaded', JSON.stringify(first))
        assert.deepStrictEqual(yield* kernel.invokeEncoded('tags.normalize', { tags: ['B', 'a'] }), { tags: ['a', 'b'] })
        assert.strictEqual(yield* kernel.invokeEncoded('wasm.whoami', {}), 'Ada')
        const before = Number(yield* kernel.invokeEncoded('probe.pid', {}))
        assert.isTrue(yield* host.isAlive(before))
        const history = yield* plugins.history
        assert.isTrue(history.some(entry => entry.status === 'active'))

        yield* write('probe', probe('1.0.1'))
        const second = yield* plugins.reload
        assert.strictEqual(second._tag, 'Reloaded', JSON.stringify(second))
        const after = Number(yield* kernel.invokeEncoded('probe.pid', {}))
        assert.notStrictEqual(after, before)
        // The retired generation's process is stopped in the background once its generation drained.
        yield* host.isAlive(before).pipe(Effect.repeat({ until: alive => !alive, schedule: Schedule.spaced('20 millis') }), Effect.timeout('5 seconds'))
        assert.isTrue(yield* host.isAlive(after))
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two Python starts (~0.5 s each on this machine) and the old one's shutdown.
    15_000,
  )
})
