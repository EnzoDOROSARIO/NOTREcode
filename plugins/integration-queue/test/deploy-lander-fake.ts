import { Effect, type FileSystem, type Path } from 'effect'
import type { Answering } from './answered-programs.ts'

/**
 * What Node answers for `tooling/land-queue/deploy-lander.ts`, so no test reaches a host. `--drift` compares each host's
 * `sha-<host>` file in `dir` to main's; an install writes main's sha to the hosts LANDER_DEPLOY_HOSTS names, skips one with
 * a `busy-<host>` file, fails when `fail-<host>` exists, and appends the hosts it was given to `deploys`. A host with a
 * `gone-<host>` file does not answer. `tooling/land-queue/test/deploy-lander.test.ts` runs the real program.
 */
export const deployLanderIn = (fs: FileSystem.FileSystem, path: Path.Path, dir: string): Answering =>
  Effect.fnUntraced(function* ({ args, env }) {
    const main = 'a'.repeat(64)
    const given = (env['LANDER_DEPLOY_HOSTS'] ?? '').trim()
    const hosts = given.split(' ').map(spec => spec.split(',')[0] ?? '')
    const marked = (mark: string) => Effect.filter(hosts, host => fs.exists(path.join(dir, `${mark}-${host}`)))
    if (args[1] === '--drift') {
      const gone = yield* marked('gone')
      const states = yield* Effect.forEach(hosts, host =>
        gone.includes(host)
          ? Effect.succeed({ current: false, line: `skip ${host}: unreachable` })
          : Effect.map(fs.readFileString(path.join(dir, `sha-${host}`)).pipe(Effect.orElseSucceed(() => 'b'.repeat(64))), sha =>
              sha === main
                ? { current: true, line: `ok ${host}` }
                : { current: false, line: `skip ${host}: land-git.sh ${sha.slice(0, 12)} != main ${main.slice(0, 12)}` },
            ),
      )
      const code = states.some(state => state.current) ? 0 : gone.length === hosts.length ? 4 : 3

      return { code, stdout: `${[`main ${main} land-git.sh`, ...states.map(state => state.line)].join('\n')}\n` }
    }
    yield* fs.writeFileString(path.join(dir, 'deploys'), `${given}\n`, { flag: 'a' })
    if ((yield* marked('fail')).length > 0) return { code: 1, stderr: 'deploy-lander: copy failed\n' }
    const busy = yield* marked('busy')
    yield* Effect.forEach(
      hosts.filter(host => !busy.includes(host)),
      host => fs.writeFileString(path.join(dir, `sha-${host}`), main),
      { discard: true },
    )

    return { stdout: busy.map(host => `skip ${host}: its gate is running\n`).join('') }
  }, Effect.orDie)
