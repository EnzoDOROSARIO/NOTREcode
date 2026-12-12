import { KeeperClient } from '@notrecode/agent-runtimes/keeper/client'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Option, Path, Schedule } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { served } from '../served.ts'

/**
 * Stops every warm session keeper of this home (`<home>/agent-runtimes/keepers/session-*.json`): closes the CLI's stdin the
 * way an idle one expects and waits for it, so the keeper removes its record and spool and exits. Answers how many it
 * stopped; a record whose keeper no longer runs is not counted and leaves its spool for the next server.
 */
const stopWarmSessions = Effect.fn('warm sessions stop')(function* (home: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(home, 'agent-runtimes', 'keepers')
  const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const ids = names.filter(name => name.startsWith('session-') && name.endsWith('.json')).map(name => name.slice(0, -'.json'.length))
  const records = yield* Effect.forEach(ids, id => KeeperClient.find({ home, runId: id }), { concurrency: 'unbounded' })
  const live = records.flatMap(record => (Option.isSome(record) ? [record.value] : []))
  yield* Effect.forEach(live, record => KeeperClient.reap(record), { discard: true, concurrency: 'unbounded' })
  return live.length
})

/**
 * `notre serve stop`: drains this home's `notre serve` and exits. Owner, 2026-12-11: a plain stop does not end warm
 * sessions — they keep working under their keepers, the server leaves them alone, and the next server adopts them and posts
 * what they produced meanwhile. `--keepers` is the explicit way to stop them; it prints how many it stopped.
 */
export const runServeStop = Effect.fn('serve stop')(function* (options: { readonly keepers: boolean }) {
  const out = yield* Output
  const host = yield* Host
  const home = yield* served.home
  const live = yield* served.liveServer(home)
  if (Option.isSome(live)) {
    if (live.value.unit !== undefined)
      return yield* cliErrors.failure(
        `this home's \`notre serve\` runs under ${live.value.unit}, which starts it again once its pid stops`,
        `Stop the unit itself (\`systemctl --user stop ${live.value.unit}\`, or \`launchctl bootout gui/$(id -u)/${live.value.unit}\`), then run \`notre serve stop --keepers\` to stop the warm sessions.`,
      )
    yield* host.signal({ pid: live.value.pid, signal: 'SIGTERM' })
    yield* host
      .isAlive(live.value.pid)
      .pipe(Effect.repeat({ schedule: Schedule.spaced('100 millis'), while: alive => alive }), Effect.timeoutOption('20 seconds'))
    yield* out.line(`stopped ${live.value.url} (pid ${String(live.value.pid)})`)
  } else yield* out.status('no `notre serve` runs this home')
  if (!options.keepers) return
  const stopped = yield* stopWarmSessions(home)
  yield* out.line(`${String(stopped)} warm session${stopped === 1 ? '' : 's'} stopped`)
})
