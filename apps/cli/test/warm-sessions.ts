import { Host } from '@notrecode/host'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'

/** The keeper record fields a test reads: the keeper and the CLI it holds. */
export const KeeperPids = Schema.fromJsonString(Schema.Struct({ pid: Schema.Int, childPid: Schema.NullOr(Schema.Int) }))

/**
 * Ends the CLI sessions a scratch home still has when its scope closes: a keeper outlives its turn and its server on
 * purpose, so nothing else stops it (golden rule 13). Call it before the home's servers start: finalizers run last first, so
 * every server has stopped by then and none starts another.
 */
export const endWarmSessions = (home: string) =>
  Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const keepers = path.join(home, 'agent-runtimes', 'keepers')
      const names = yield* fs.readDirectory(keepers).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      for (const name of names.filter(file => file.endsWith('.json') && !file.endsWith('.wake.json'))) {
        // A keeper that leaves by itself removes its record between the listing and this read.
        const record = Option.flatMap(yield* fs.readFileString(path.join(keepers, name)).pipe(Effect.option), Schema.decodeUnknownOption(KeeperPids))
        if (Option.isNone(record)) continue
        const { pid, childPid } = record.value
        yield* host.signal({ pid, signal: 'SIGKILL' }).pipe(Effect.ignore)
        if (childPid !== null) yield* host.signalGroup({ pid: childPid, signal: 'SIGKILL' }).pipe(Effect.ignore)
      }
    }),
  )
