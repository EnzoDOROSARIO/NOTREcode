import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { fsWrite } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { testWorkspace } from './harness.ts'

/**
 * Checks against the real TypeScript language server, when this machine has one. It is optional: the fake server tests
 * cover the protocol, and a missing binary is not a failure of this package.
 *
 * Where the binary comes from is the whole of `plans/17` row L2: `TYPESCRIPT_LANGUAGE_SERVER` (an explicit path), then
 * `command -v` on `PATH`, then this checkout's `node_modules/.bin`. The `PATH` step was missing: a `nix shell
 * nixpkgs#typescript-language-server` puts the binary on `PATH` and nowhere near `node_modules`, while the periodic check
 * `code-intel/typescript-language-server` requires it on `PATH` and then asks this file for a passing test — which,
 * looking only in `node_modules/.bin`, it could never report.
 */
const repo = globalThis.process.cwd()

/** `command -v <name>` in a shell, the answer Effect has no `which` for; nothing when the shell or the binary is missing. */
const onPath = (name: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('sh', ['-c', `command -v ${name}`])).pipe(Effect.orElseSucceed(() => undefined))
    if (handle === undefined) return undefined
    const [exitCode, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' })

    const found = stdout.trim()
    return Number(exitCode) === 0 && found !== '' ? found : undefined
  })

/**
 * `typescript-language-server` drives a `tsserver`, and cannot always find one: a nix build, or a checkout whose
 * `typescript` is 7 (which ships `tsc` and no `tsserver`), leaves it guessing. A `typescript/lib` holding `tsserver.js`
 * next to the server wins over this checkout's; no candidate means no option, and the server resolves its own.
 */
const tsserverOf = (server: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const candidates = [path.join(path.dirname(server), '..', 'typescript', 'lib'), path.join(repo, 'node_modules', 'typescript', 'lib')]
    for (const candidate of candidates) {
      const found = yield* fs.exists(path.join(candidate, 'tsserver.js')).pipe(Effect.orElseSucceed(() => false))
      if (found) return candidate
    }

    return undefined
  })

const resolved = await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const exists = (candidate: string) => fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))
      const local = path.join(repo, 'node_modules', '.bin', 'typescript-language-server')
      const explicit = globalThis.process.env['TYPESCRIPT_LANGUAGE_SERVER']
      const fromPath = yield* onPath('typescript-language-server')
      const server = explicit !== undefined && (yield* exists(explicit)) ? explicit : (fromPath ?? ((yield* exists(local)) ? local : undefined))

      if (server === undefined) return { server: undefined, tsserver: undefined }
      return { server, tsserver: yield* tsserverOf(server) }
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
)

const realSettings = (scripts: { readonly execPath: string; readonly server: string }): CodeIntelSettings => ({
  formatting: { enabled: false },
  diagnostics: { timeoutMs: 15_000, startTimeoutMs: 20_000 },
  servers: [
    {
      language: 'typescript',
      extensions: ['.ts', '.tsx'],
      command: [scripts.execPath, scripts.server, '--stdio'],
      // 4.x takes the tsserver path here: `--tsserver-path` is gone from its CLI, and passing it makes it exit.
      ...(resolved.tsserver === undefined ? {} : { initializationOptions: { tsserver: { path: resolved.tsserver } } }),
    },
  ],
})

describe.skipIf(resolved.server === undefined)('real typescript-language-server', () => {
  it.live(
    'reports a type error the edit introduced',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }) },
          codeIntel: scripts => realSettings({ execPath: scripts.execPath, server: resolved.server ?? '' }),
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
