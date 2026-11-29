import { contribute, definePlugin } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, type FileSystem, Layer, type Path } from 'effect'
import type { SqlClient } from 'effect/sql'
import * as Digest from 'effect/crypto/Digest'
import { backupOperations, installationBackup, installationRestore, installationRestorePreview } from './backup-contracts.ts'
import { RuntimeConfig } from './config.ts'
import { PluginControl } from './plugin-control.ts'

const restoreLine = '{action}\t{path}'

/** One command group, `mao backup create | preview | restore`, instead of the generated `mao installation …` spellings. */
const exposures = exposeTools({
  name: 'backup',
  entries: [
    {
      _tag: 'Tool',
      operation: installationBackup.id,
      cli: { path: ['backup', 'create'], capabilities: [] },
      render: {
        _tag: 'Text',
        lines: [
          // One labelled row per fact about the archive, keyed to what it answers: what was written, how big, what the
          // database cost, the digest that proves it, and what was deliberately left out. The digest is printed whole —
          // it is the archive's identity, and a piped `sha256sum` line has to match it — and the omissions each get a row,
          // `left out` once per row so a wrapped line still says which column it belongs to.
          '✓ backed up to {archive}',
          '  size      {bytes} bytes',
          '  database  {database.bytes} bytes, {database.migrations} migrations[[, {files} file(s)]]',
          '  sha256    {sha256}',
          { each: 'excluded', lines: ['  left out  {.}'] },
          { each: 'skipped', lines: ['  skipped   {path}: {reason}'] },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: installationRestorePreview.id,
      cli: { path: ['backup', 'preview'], positional: ['archive'], capabilities: [] },
      render: {
        _tag: 'Text',
        lines: [
          'restore {archive} (from {sourceHome}, {createdAt|time}) into {home}{fresh|yes: (fresh home)} · checksums verified',
          'database {database.action}\t{database.target}{database.atRestart|yes: · swapped in at the next start}',
          { each: 'files', lines: [restoreLine] },
          '{next}',
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: installationRestore.id,
      destructive: true,
      cli: { path: ['backup', 'restore'], positional: ['archive'], capabilities: [] },
      render: {
        _tag: 'Text',
        lines: ['restored {archive} into {home}', 'database {database.action}\t{database.target}', { each: 'files', lines: [restoreLine] }, '{next}'],
      },
    },
  ],
})

/** The operations and their exposure; `backup-builtin.ts` imports this module only when the built-in is enabled. */
export const backupPlugin = definePlugin({
  id: 'backup',
  version: '0.1.0',
  operations: backupOperations,
  setup: Effect.gen(function* () {
    const config = yield* RuntimeConfig
    const control = yield* PluginControl
    const digest = yield* Layer.build(Digest.layerWebCrypto)
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | SqlClient.SqlClient>()
    const current = { home: config.home, sqlite: config.sqlite }
    // The archive code is imported on the first call: a boot pays for the contracts only.
    const archive = <A, E>(
      use: (
        backup: typeof import('./backup.ts').InstallationBackup,
      ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | SqlClient.SqlClient | Digest.Digest>,
    ) =>
      Effect.promise(() => import('./backup.ts')).pipe(
        Effect.flatMap(module => use(module.InstallationBackup)),
        Effect.provideContext(digest),
        Effect.provideContext(services),
      )
    const contributions = [
      contribute(installationBackup).impl({
        name: 'archive',
        run: input => archive(backup => backup.backup({ home: config.home, dataDir: config.dataDir, sqlite: config.sqlite, input })),
      }),
      contribute(installationRestorePreview).impl({
        name: 'archive',
        run: input => archive(backup => backup.preview({ archive: input.archive, home: input.home ?? config.home, current })),
      }),
      contribute(installationRestore).impl({
        name: 'archive',
        run: input => archive(backup => backup.restore({ archive: input.archive, home: input.home ?? config.home, current })),
      }),
    ]
    // `tools.exposed` belongs to the mcp built-in; marking without it would target an operation this generation lacks.
    return (yield* control.active).builtin.includes('mcp') ? [...contributions, exposures] : contributions
  }),
})
