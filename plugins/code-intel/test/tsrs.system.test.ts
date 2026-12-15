import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { fsWrite } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { testWorkspace } from './harness.ts'

/**
 * Checks against the TypeScript native server (`tsrs --lsp`), the default this checkout resolves. Optional: the fake
 * server tests cover the protocol, and a missing binary is not a failure of this package.
 */
const nativeServer = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const candidate = path.join(globalThis.process.cwd(), 'node_modules', '.bin', 'tsrs')
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))

    return exists ? candidate : undefined
  }).pipe(Effect.provide(NodeServices.layer)),
)

const nativeSettings = (scripts: { readonly execPath: string; readonly server: string }): CodeIntelSettings => ({
  formatting: { enabled: false },
  diagnostics: { timeoutMs: 20_000, startTimeoutMs: 25_000 },
  servers: [{ language: 'typescript', extensions: ['.ts'], command: [scripts.server, '--lsp', '--stdio'] }],
})

describe.skipIf(nativeServer === undefined)('real tsrs language server', () => {
  it.live(
    'reports the type error the edit introduced',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }) },
          codeIntel: scripts => nativeSettings({ execPath: scripts.execPath, server: nativeServer ?? '' }),
        })
        const written = yield* workspace.kernel.invoke(fsWrite, { path: 'index.ts', content: "export const value: number = 'not a number'\n" })
        const diagnostics = written.diagnostics ?? []
        assert.isTrue(
          diagnostics.some(diagnostic => diagnostic.severity === 'error' && diagnostic.file === 'index.ts'),
          `expected a type error, got ${JSON.stringify(diagnostics)}`,
        )
      }),
    90_000,
  )
})
