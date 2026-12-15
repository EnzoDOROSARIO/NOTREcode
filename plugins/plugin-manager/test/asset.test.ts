import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { PluginManifest } from '@notrecode/runtime'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { pluginsAsset, pluginsInstall } from '../src/contracts.ts'
import { scratch, session, writeGreeter } from './harness.ts'

// Each test boots a runtime and installs a plugin from disk: seconds, not milliseconds.
const boots = 30_000

/** The eight bytes every PNG starts with, and a little more: what the page would draw. */
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

describe('plugins.asset (D3: declared screenshot files only)', () => {
  it.live(
    'serves a declared screenshot and refuses an undeclared file, a ../ path and a symlink out of the package',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        const manifestFile = path.join(source, 'notrecode.plugin.json')
        const manifest = Schema.decodeUnknownSync(Schema.fromJsonString(PluginManifest))(yield* fs.readFileString(manifestFile))
        yield* fs.writeFileString(
          manifestFile,
          JSON.stringify({
            ...manifest,
            screenshots: [
              { file: 'artifacts/greeter-desktop-1.png', caption: 'The greeting', surface: 'desktop' },
              { file: 'artifacts/escape-desktop-1.png', caption: 'A link out', surface: 'desktop' },
            ],
          }),
        )
        yield* fs.makeDirectory(path.join(source, 'artifacts'))
        yield* fs.writeFile(path.join(source, 'artifacts', 'greeter-desktop-1.png'), png)
        yield* fs.writeFile(path.join(source, 'artifacts', 'secret.png'), png)
        const outside = path.join(dirs.root, 'outside.png')
        yield* fs.writeFile(outside, png)
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(pluginsInstall, { source, grant: ['trusted'] })
            // The link is made in the installed copy, as a plugin update could leave one.
            const contents = path.join(dirs.home, 'plugins', 'greeter', 'content')
            const [content] = yield* fs.readDirectory(contents)
            yield* fs.symlink(outside, path.join(contents, content ?? '', 'artifacts', 'escape-desktop-1.png'))

            const served = yield* kernel.invoke(pluginsAsset, { id: 'greeter', file: 'artifacts/greeter-desktop-1.png' })
            assert.strictEqual(served.mediaType, 'image/png')
            assert.strictEqual(served.base64, Base64.encode(png))
            assert.strictEqual(served.size, png.length)

            const refusal = (file: string) => Effect.flip(kernel.invoke(pluginsAsset, { id: 'greeter', file }))
            assert.include((yield* refusal('artifacts/secret.png')).message, 'not a screenshot greeter declares')
            assert.include((yield* refusal('../notrecode.plugin.json')).message, 'not a screenshot greeter declares')
            assert.include((yield* refusal('artifacts/../artifacts/greeter-desktop-1.png')).message, 'not a screenshot greeter declares')
            assert.include((yield* refusal('artifacts/escape-desktop-1.png')).message, 'outside its package')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
