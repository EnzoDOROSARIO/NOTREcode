import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { resolveServers } from '../src/lsp/servers.ts'

const withRoot = <A>(
  files: ReadonlyArray<string>,
  use: (input: { readonly root: string; readonly path: Path.Path }) => Effect.Effect<A, unknown, FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'code-intel-servers-' })
    yield* Effect.forEach(
      files,
      file =>
        Effect.andThen(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), fs.writeFileString(path.join(root, file), '#!/bin/sh\n')),
      { discard: true },
    )
    return yield* use({ root, path })
  }).pipe(Effect.provide(NodeServices.layer))

const settings = (servers?: CodeIntelSettings['servers']): CodeIntelSettings => (servers === undefined ? {} : { servers })

describe('language server resolution', () => {
  it.live('finds a local tsrs and runs it in LSP mode over stdio', () =>
    withRoot(['node_modules/.bin/tsrs'], ({ root, path }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const resolved = yield* resolveServers({ fs, path, root, settings: settings() })
        const typescript = resolved.servers[0]
        assert.strictEqual(typescript?.language, 'typescript')
        assert.strictEqual(typescript?.source, 'local tsrs')
        assert.deepStrictEqual(typescript?.command.slice(1), ['--lsp', '--stdio'])
        assert.include(typescript?.extensions ?? [], '.tsx')
      }),
    ),
  )

  it.live('prefers tsgo over tsrs when both are installed, in the documented candidate order', () =>
    withRoot(['node_modules/.bin/tsrs', 'node_modules/.bin/tsgo'], ({ root, path }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const resolved = yield* resolveServers({ fs, path, root, settings: settings() })
        assert.strictEqual(resolved.servers[0]?.source, 'local tsgo')
        assert.deepStrictEqual(resolved.servers[0]?.command.slice(1), ['--lsp', '--stdio'])
      }),
    ),
  )

  it.live('falls back to the standard binary on PATH when the workspace has none', () =>
    withRoot([], ({ root, path }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const resolved = yield* resolveServers({ fs, path, root, settings: settings() })
        assert.deepStrictEqual(resolved.servers[0]?.command, ['typescript-language-server', '--stdio'])
        assert.strictEqual(resolved.servers[0]?.source, 'PATH typescript-language-server')
      }),
    ),
  )

  it.live('a configured entry replaces the default for its language, and a disabled language is gone', () =>
    withRoot([], ({ root, path }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const custom = yield* resolveServers({
          fs,
          path,
          root,
          settings: settings([{ language: 'typescript', extensions: ['.ts'], command: ['my-ts-ls', '--stdio'] }]),
        })
        assert.deepStrictEqual(custom.servers[0]?.command, ['my-ts-ls', '--stdio'])
        assert.deepStrictEqual(custom.servers[0]?.extensions, ['.ts'])
        assert.strictEqual(custom.servers[0]?.source, 'configured')
        const disabled = yield* resolveServers({ fs, path, root, settings: settings([{ language: 'typescript', disabled: true }]) })
        assert.deepStrictEqual(disabled.servers, [])
      }),
    ),
  )

  it.live('a configured language without a command or extensions is reported, never silently dropped', () =>
    withRoot([], ({ root, path }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const resolved = yield* resolveServers({ fs, path, root, settings: settings([{ language: 'python', command: ['pylsp'] }]) })
        assert.deepStrictEqual(
          resolved.unavailable.map(entry => entry.language),
          ['python'],
        )
        assert.match(resolved.unavailable[0]?.reason ?? '', /servers\[\]\.command/u)
      }),
    ),
  )
})
