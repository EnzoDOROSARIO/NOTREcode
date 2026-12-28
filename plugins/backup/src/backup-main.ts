/**
 * One gate backup, in a child the server starts under `nice -n 19` and lets go of: it outlives the server that started
 * it, so a restart lands on a backup that is still running instead of killing it and starting over.
 *
 * The child owns its attempt (`gate-backup.ts`): its first act names its pid and its two working copies in the gate's
 * record, so the next server joins it; a failure is written there for the next reader; a success removes it, and the
 * archive plus its `.verified.json` record are what the next `installation.recentBackup` trusts. A child killed outright
 * leaves the record and its copies behind, which the next server reaps only because the record proves the owner dead.
 * Every write keeps the record's cut, so a child that dies still doubles the wait the cuts before it earned.
 *
 * It opens the live database read-only: a backup has no business holding a write lock on a server's database. The copy
 * itself is made by a process of its own (`database-copy.ts`).
 *
 *   node --no-warnings backup-main.ts <home> <dataDir> <sqlite> <archive> <gate> <record> [level] [minFreeBytes]
 *   notre __backup <same arguments>            (a shipped bundle, re-entering itself)
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host/host'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Clock, Effect, Path, Stdio } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { InstallationBackup } from './backup.ts'
import { Child } from './child-command.ts'
import { DatabaseSizeLog } from './database-sizes.ts'
import { Gate, type GateAttempt } from './gate-backup.ts'

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const [home = '', dataDir = '', sqlite = '', archive = '', gate = '', record = '', level = '', minFreeBytes = ''] = Child.args({
    args: yield* (yield* Stdio.Stdio).args,
    entry: Child.backup,
  })
  const host = yield* Host
  const service = yield* ChildProcessSpawner.ChildProcessSpawner
  const token = WallClock.randomId().slice(0, 8)
  // Both working copies sit beside the archives, so a kill leaves them where the next server looks for them, and the
  // record names them before they exist: a leftover no record names can never be mistaken for one an attempt owns.
  const scratch = path.join(gate, `notrecode-backup-${process.pid}-${token}`)
  const stage = path.join(gate, `.notrecode-backup-${process.pid}-${token}`)
  const startedAt = yield* Clock.currentTimeMillis
  const attempt: GateAttempt = { phase: 'running', pid: process.pid, startedAt, archive, scratch: [scratch, stage] }
  yield* Gate.writeAttempt(record, attempt)
  const written = yield* InstallationBackup.backup({
    home,
    dataDir,
    sqlite,
    input: { out: archive },
    paths: { scratch, stage },
    starter: { service, execPath: host.execPath, script: host.script, platform: host.platform },
    ...(minFreeBytes === '' ? {} : { minFreeBytes: Number(minFreeBytes) }),
    // A size nobody could measure must not cost the backup.
    measure: snapshot =>
      DatabaseSizeLog.record({ home, snapshot }).pipe(
        Effect.catchCause(cause => Effect.logWarning('backup: the sizes of the tables could not be measured; the backup goes on', cause)),
      ),
    ...(level === '' ? {} : { level: Number(level) }),
  }).pipe(
    Effect.provide(SqlitePlatform.open({ filename: sqlite, readonly: true })),
    Effect.tapError(error =>
      Gate.writeAttempt(record, {
        ...attempt,
        phase: 'failed',
        ...Gate.why(error),
      }),
    ),
  )
  // The archive and its record are on disk, and the attempt is over: the next gate asks for a new one, never this one.
  yield* Gate.removeState(record)

  return written
})

/** Runs this child in the process it is the entry of. Exported, so a bundle re-enters it as `notre __backup`. */
export const runBackupChild = () => NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))

// A source checkout runs this file (`child-command.ts`); a bundle loads it as an entry and calls `runBackupChild` itself.
if (globalThis.process?.argv[1]?.endsWith('backup-main.ts') === true) runBackupChild()
