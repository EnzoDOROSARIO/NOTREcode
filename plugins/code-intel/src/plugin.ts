import { contribute, definePlugin } from '@maocode/kernel'
import { ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { CodeIntelSettings, codeDiagnostics, codeIntelOperations, codeSymbols } from './contracts.ts'
import { Diagnostics } from './diagnostics.ts'
import { codeIntelFinalizers } from './finalize.ts'
import { Formatting } from './format.ts'
import { makeServerPool } from './lsp/servers.ts'

/**
 * Format-on-write (`finalize` on the tools-core file mutations) and LSP diagnostics (`finalize` plus `code.diagnostics`
 * and `code.symbols`). Needs `FileSystem`, `Path` and `ChildProcessSpawner` (all in `NodeServices.layer`) from the entry
 * point; language servers start lazily on the first matching edit and stop with the plugin scope.
 */
export const codeIntelPlugin = (options: CodeIntelSettings = {}) =>
  definePlugin({
    id: 'code-intel',
    version: '0.1.0',
    operations: codeIntelOperations,
    setup: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const settings = yield* Schema.decodeUnknownEffect(CodeIntelSettings)(options).pipe(
        Effect.mapError(error => new Error(`code-intel options do not decode: ${error.message}`)),
      )
      const scope = yield* Effect.scope
      const pool = makeServerPool({ fs, path, spawner, settings, scope })
      const deps = {
        fs,
        path,
        spawner,
        settings,
        mutations: settings.fileMutations !== false,
        pool,
        formatters: (settings.formatting?.formatters ?? []).map(Formatting.resolveConfigured),
        detect: settings.formatting?.detect ?? true,
      }
      const diagnostics = contribute(codeDiagnostics).impl({
        name: 'diagnostics',
        strength: 'default',
        run: input => Diagnostics.run(deps, input),
      })
      const symbols = contribute(codeSymbols).impl({
        name: 'symbols',
        strength: 'default',
        run: input => Diagnostics.symbols(deps, input),
      })
      return [...(deps.mutations ? codeIntelFinalizers(deps) : []), diagnostics, symbols]
    }),
  })
