import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { fsWrite } from '@maocode/tools-core/contracts'
import { Effect, FileSystem, Path } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { testWorkspace } from './harness.ts'

/**
 * Checks against the real TypeScript language server, when the checkout has one. It is optional: the fake server tests
 * cover the protocol, and a missing binary is not a failure of this package.
 */
const realServer = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const candidates = [path.join(globalThis.process.cwd(), 'node_modules', '.bin', 'typescript-language-server')]
    const found = yield* Effect.forEach(candidates, candidate => fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)), {
      concurrency: 'unbounded',
    })
    const index = found.findIndex(Boolean)
    return index === -1 ? undefined : candidates[index]
  }).pipe(Effect.provide(NodeServices.layer)),
)

const realSettings = (scripts: { readonly execPath: string; readonly server: string }): CodeIntelSettings => ({
  formatting: { enabled: false },
  diagnostics: { timeoutMs: 15_000, startTimeoutMs: 20_000 },
  servers: [{ language: 'typescript', extensions: ['.ts', '.tsx'], command: [scripts.execPath, scripts.server, '--stdio'] }],
})

describe.skipIf(realServer === undefined)('real typescript-language-server', () => {
  it.live(
    'reports a type error the edit introduced',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }) },
          codeIntel: scripts => realSettings({ execPath: scripts.execPath, server: realServer ?? '' }),
        })
        const written = yield* workspace.kernel.invoke(fsWrite, { path: 'index.ts', content: "export const value: number = 'not a number'\n" })
        const diagnostics = written.diagnostics ?? []
        assert.isTrue(
          diagnostics.some(diagnostic => diagnostic.severity === 'error' && diagnostic.file === 'index.ts'),
          `expected a type error, got ${JSON.stringify(diagnostics)}`,
        )
      }),
    60_000,
  )
})
