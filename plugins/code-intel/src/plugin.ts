import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { claimApprovalIssuer } from '@notrecode/kernel/approval-claim'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel, KernelHandle } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { claimSpawnSlot, releaseSpawnSlot } from '@notrecode/tools-core/spawn-guard'
import { Digest } from 'effect/crypto'
import { ChildProcessSpawner } from 'effect/process'
import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import {
  CodeIntelSettings,
  codeActions,
  codeApplyAction,
  codeDiagnostics,
  codeIntelOperations,
  codeRename,
  codeRenamePreview,
  codeSymbols,
} from './contracts.ts'
import { Diagnostics } from './diagnostics.ts'
import { codeIntelFinalizers } from './finalize.ts'
import { Formatting } from './format.ts'
import { makeServerPool } from './lsp/servers.ts'
import { Refactor } from './refactor.ts'
import { problemsPanel } from './ui-metadata.ts'

/** Its panel (N6): the diagnostics of the files a thread changed, and a Refresh that reads them again. */
const problemsUi = contributeUi({ plugin: 'code-intel', entries: [problemsPanel] })

/** The settings the caller passed are not `CodeIntelSettings`, so every operation would run half configured. */
class CodeIntelOptionsInvalid extends Schema.TaggedError<CodeIntelOptionsInvalid>()('CodeIntelOptionsInvalid', {
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Fix the code-intel settings under plugins.builtin.code-intel.config in `notre config edit`, or drop code-intel from the generation.'),
    ),
  ),
}) {}

/**
 * Format-on-write (`finalize` on the tools-core file mutations), LSP diagnostics (`code.diagnostics`, `code.symbols`),
 * preview-first refactors (`code.renamePreview`, `code.rename`, `code.actions`, `code.applyAction`) and the Problems panel
 * (`ui.contributions`). Needs `FileSystem`, `Path` and `ChildProcessSpawner` (all in `NodeServices.layer`) from the entry
 * point; language servers start lazily on the first matching edit and stop with the plugin scope.
 */
export const codeIntelPlugin = (options: CodeIntelSettings = {}) =>
  definePlugin({
    id: 'code-intel',
    version: '0.1.0',
    operations: codeIntelOperations,
    setup: Effect.gen(function* () {
      // First statement: the claim closes when setup ends, and an approved rename resumes only with its issuer.
      const approvals = Option.getOrUndefined(yield* claimApprovalIssuer)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const settings = yield* Schema.decodeUnknownEffect(CodeIntelSettings)(options).pipe(
        Effect.mapError(error => new CodeIntelOptionsInvalid({ message: `code-intel options do not decode: ${error.message}` })),
      )
      const scope = yield* Effect.scope
      const kernelHandle = yield* KernelHandle
      const inKernel = <A>(effect: Effect.Effect<A, never, Kernel>) =>
        Effect.flatMap(kernelHandle.ready, kernel => effect.pipe(Effect.provideService(Kernel, kernel)))
      const guard = {
        claim: (command: string) => inKernel(claimSpawnSlot(command)),
        release: (ticket: string) => inKernel(releaseSpawnSlot(ticket)),
      }
      const pool = yield* makeServerPool({ fs, path, spawner, settings, scope, guard })
      const digest = Context.get(yield* Layer.build(Digest.layerWebCrypto), Digest.Digest)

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
      const refactor = {
        pool,
        fs,
        path,
        settings,
        digestHex: (data: Uint8Array) => digest.digestHex(Digest.sha256, data),
        approvals,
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
      const renamePreview = contribute(codeRenamePreview).impl({
        name: 'rename-preview',
        strength: 'default',
        run: input => Refactor.renamePreview(refactor, input),
      })
      const rename = contribute(codeRename).impl({
        name: 'rename',
        strength: 'default',
        run: input => Refactor.rename(refactor, input),
      })
      const actions = contribute(codeActions).impl({
        name: 'actions',
        strength: 'default',
        run: input => Refactor.actions(refactor, input),
      })
      const applyAction = contribute(codeApplyAction).impl({
        name: 'apply-action',
        strength: 'default',
        run: input => Refactor.applyAction(refactor, input),
      })
      return [...(deps.mutations ? codeIntelFinalizers(deps) : []), diagnostics, symbols, renamePreview, rename, actions, applyAction, problemsUi]
    }),
  })
