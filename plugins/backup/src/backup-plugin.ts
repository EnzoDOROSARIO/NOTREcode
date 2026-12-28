import { Host } from '@notrecode/host/host'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, KernelHandle } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { repeatPass } from '@notrecode/storage/repeated-pass'
import { Deferred, Effect, type FileSystem, Layer, Option, type Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import * as Digest from 'effect/crypto/Digest'
import {
  backupOperations,
  installationBackup,
  installationDatabaseSizes,
  installationRecentBackup,
  installationRestore,
  installationRestorePreview,
} from './backup-contracts.ts'
import { DailyBackup } from './daily-backup.ts'
import { backupSection } from './ui-metadata.ts'
// Type only: the archive module loads on the first call, so a boot pays for the contracts only.
import type { GateOptions } from './backup.ts'

const restoreLine = '{action}\t{path}'

/** One command group, `notre backup create | preview | restore`, instead of the generated `notre installation …` spellings. */
const backupExposures = exposeTools({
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
      operation: installationRecentBackup.id,
      cli: { path: ['backup', 'recent'], capabilities: [] },
      render: { _tag: 'Text', lines: ['{archive} · {createdAt|time}{taken|yes: · taken now}'] },
    },
    {
      _tag: 'Tool',
      operation: installationDatabaseSizes.id,
      cli: { path: ['backup', 'sizes'], capabilities: [] },
      render: {
        _tag: 'Text',
        lines: [
          {
            when: '{measuredAt}',
            lines: [
              'database {fileBytes|bytes}, {freeBytes|bytes} of it free · measured {measuredAt|ago}',
              '',
              '    table   indexes    per day        rows  name',
            ],
          },
          {
            each: 'tables',
            lines: ['{bytes|bytes|padStart:9} {indexBytes|bytes|padStart:9} {bytesPerDay|bytes|default:?|padStart:10} {rows|padStart:11}  {name}'],
          },
          '[[{next}]]',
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

/** The installation's own paths, read by the runtime's built-in entry: a plugin reads no runtime service. */
export interface BackupOptions {
  readonly home: string
  readonly dataDir: string
  readonly sqlite: string
  /** Whether `mcp` is active: `tools.exposed` is that plugin's operation, so marking without it would target nothing. */
  readonly expose: boolean
  /** Takes a checked backup every day (`daily-backup.ts`). Off unless the caller asks. */
  readonly daily?: boolean | undefined
  /** `plugins.builtin.backup.config` (`settings.ts`): the archive's level and the gate's pacing, unset by default. */
  readonly gate?: GateOptions | undefined
}

/**
 * Backup and restore of a whole installation, plus its Settings island. The runtime's `backup` built-in loads this
 * package and hands it the paths; `backup.ts` (the archive) loads on the first call, so a boot pays for the contracts only.
 */
export const backupPlugin = (options: BackupOptions) =>
  definePlugin({
    id: 'backup',
    version: '0.1.0',
    operations: backupOperations,
    setup: Effect.gen(function* () {
      const digest = yield* Layer.build(Digest.layerWebCrypto)
      const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | SqlClient.SqlClient>()

      const current = { home: options.home, sqlite: options.sqlite }
      // The runtime provides a spawner; a bare kernel (tests) checks archives in process instead. `script` is how a shipped
      // bundle starts its children: it re-enters itself, because no `backup-main.ts` sits beside its chunks (`child-command.ts`).
      const host = yield* Host
      const spawner = Option.getOrUndefined(
        Option.map(yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner), service => ({
          service,
          execPath: host.execPath,
          script: host.script,
          platform: host.platform,
        })),
      )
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
      const take = (maxAgeMillis: number, reuseOnly = false) =>
        archive(backup =>
          backup.recent({ home: options.home, dataDir: options.dataDir, sqlite: options.sqlite, maxAgeMillis, reuseOnly, spawner, gate: options.gate }),
        )
      // One gate backup per process: a pass that asks while another's backup runs waits for it instead of racing it.
      // The backup runs in the plugin's scope, so a caller interrupted mid-wait leaves it to finish for the others.
      const scope = yield* Effect.scope
      let running: Deferred.Deferred<Effect.Success<ReturnType<typeof take>>, Effect.Error<ReturnType<typeof take>>> | undefined
      const recent = (maxAgeMillis: number, reuseOnly: boolean) =>
        Effect.suspend(() => {
          if (running !== undefined) return Deferred.await(running)
          // Nobody may join an ask that takes none: theirs could need one.
          if (reuseOnly) return take(maxAgeMillis, true)
          const done = Deferred.makeUnsafe<Effect.Success<ReturnType<typeof take>>, Effect.Error<ReturnType<typeof take>>>()
          running = done
          const settled = take(maxAgeMillis).pipe(Effect.ensuring(Effect.sync(() => (running = undefined))))

          return Effect.andThen(Effect.forkIn(Deferred.into(settled, done), scope), Deferred.await(done))
        })
      // Where no process can be started there is no server to protect and no disk of its own to fill: nothing runs daily.
      if (options.daily === true && spawner !== undefined) {
        const handle = yield* KernelHandle
        const daily = repeatPass(
          { name: 'backup:daily', handle, every: DailyBackup.every, startAfter: DailyBackup.startAfter },
          DailyBackup.pass({
            recent: recent(DailyBackup.maxAgeMillis, false),
            newestVerified: archive(backup => backup.newestVerified(options.home)),
          }),
        ).pipe(Effect.provideContext(services), withInvocation({ participant: DailyBackup.participant, scope: {}, correlationId: 'backup:daily' }))
        yield* Effect.forkScoped(Effect.flatMap(handle.ready, kernel => Effect.provideService(daily, Kernel, kernel)))
      }
      const contributions = [
        contribute(installationBackup).impl({
          name: 'archive',
          run: input =>
            archive(backup =>
              backup.backup({
                home: options.home,
                dataDir: options.dataDir,
                sqlite: options.sqlite,
                input,
                starter: spawner,
                minFreeBytes: options.gate?.minFreeBytes ?? backup.defaults.minFreeBytes,
                checkInChild: true,
              }),
            ),
        }),
        contribute(installationRestorePreview).impl({
          name: 'archive',
          run: input => archive(backup => backup.preview({ archive: input.archive, home: input.home ?? options.home, current })),
        }),
        contribute(installationRestore).impl({
          name: 'archive',
          run: input => archive(backup => backup.restore({ archive: input.archive, home: input.home ?? options.home, current })),
        }),
        contribute(installationRecentBackup).impl({
          name: 'archive',
          run: input => recent(input.maxAgeHours * 3_600_000, input.take === false),
        }),
        contribute(installationDatabaseSizes).impl({
          name: 'archive',
          run: () =>
            Effect.promise(() => import('./database-sizes.ts')).pipe(
              Effect.flatMap(module => module.DatabaseSizeLog.report(options.home)),
              Effect.provideContext(services),
            ),
        }),
        contributeUi({ plugin: 'backup', entries: [backupSection] }),
      ]

      return options.expose ? [...contributions, backupExposures] : contributions
    }),
  })
