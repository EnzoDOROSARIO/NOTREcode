import { Clock, Effect, FileSystem, Option, Path } from 'effect'
import type { QueueConfig } from './landing-config.ts'
import { ProbeRules, type QueueHost } from './landing-hosts.ts'

/**
 * The scripts a landing queue runs outside the checkout it starts from, and how it keeps them current (owner,
 * 2026-12-24: no unversioned script drives anything): the land command's script on every lander
 * (`land-git.sh`, or `land-project.sh` for another repository), and the copy of `landq.sh` beside landq.conf. The
 * consumer compares them before each landing and installs what differs (`LANDQ_AUTO_DEPLOY=0` only compares);
 * `landing.scripts` says what differs, `landing.installScripts` installs it now.
 */

/** What `deploy-lander.ts --drift` answered. */
export interface ScriptDrift {
  /** Each host's reason its script is not the versioned one; empty for a current host. */
  readonly reasons: ReadonlyMap<string, string>
  /** The versioned scripts' own hashes, as one key: a failed install is tried again once it changes. */
  readonly main: string
  /** Hosts answered and none is current. */
  readonly stale: boolean
  readonly log: ReadonlyArray<string>
  readonly broken: boolean
}

const versioned = ['land-git.sh', 'land-project.sh']

export class LandingScripts {
  /** Whether the host's land command runs a script this repository versions; any other script is that host's own. */
  static installs(command: string) {
    return versioned.includes(ProbeRules.script(command).split('/').at(-1) ?? '')
  }

  /** `LANDER_DEPLOY_HOSTS`: the hosts to compare or install on. */
  static specs(hosts: ReadonlyArray<QueueHost>) {
    return hosts
      .filter(host => LandingScripts.installs(host.command))
      .map(host => `${host.name},ssh=${host.ssh},dest=${ProbeRules.script(host.command)}`)
      .join(' ')
  }

  /** What `deploy-lander.ts` reads its places from. */
  static env(config: QueueConfig, hosts: ReadonlyArray<QueueHost>) {
    return { LANDER_DEPLOY_FLEET: config.fleet, LANDER_DEPLOY_HOSTS: ` ${LandingScripts.specs(hosts)}`, LANDER_DEPLOY_REPO: config.deployRepo }
  }

  static drift(text: string, code: number): ScriptDrift {
    const reasons = new Map<string, string>()
    const log: Array<string> = []
    const main: Array<string> = []
    for (const line of text.split('\n')) {
      if (line === '') continue
      if (line.startsWith('main ')) main.push(line.slice('main '.length).trim())
      else if (line.startsWith('skip ')) {
        const host = line.slice('skip '.length).split(':')[0] ?? ''
        reasons.set(host, line.slice(`skip ${host}: `.length))
        log.push(line)
      } else if (line.startsWith('ok ')) reasons.set(line.slice('ok '.length), '')
      else log.push(`land script drift gate: ${line}`)
    }

    return { reasons, main: main.join(' '), stale: code === 3, log, broken: code !== 0 && code !== 3 }
  }

  /** A reason an install repairs: another version of the script, or none. An unreachable host is neither. */
  static state(reason: string): 'current' | 'outdated' | 'missing' | 'unreachable' {
    if (reason === '') return 'current'
    if (/^land-(?:git|project)\.sh /u.test(reason)) return 'outdated'

    return reason.startsWith('cannot read the sha256 of ') ? 'missing' : 'unreachable'
  }

  static repairs(reason: string) {
    const state = LandingScripts.state(reason)

    return state === 'outdated' || state === 'missing'
  }
}

/** `deploy-lander.ts` beside the running code, else in the checkout landq.conf names: a bundled server has none beside it. */
export const deployScript = Effect.fnUntraced(function* (config: QueueConfig) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const places = [config.deployLander, ...Option.toArray(Option.map(config.checkout, checkout => path.join(checkout, 'tooling/land-queue/deploy-lander.ts')))]

  return yield* Effect.findFirst(places, place => fs.exists(place).pipe(Effect.orElseSucceed(() => false)))
})

export const noDeployScript = 'deploy-lander.ts was not found: set checkout= in landq.conf (setup-lander.ts --queue --checkout <dir>)'

interface LauncherCopy {
  readonly file: string
  readonly state: 'current' | 'outdated' | 'missing'
  /** The versioned text to put there. */
  readonly text: string
}

/**
 * The copy of `landq.sh` beside landq.conf, compared with the main checkout's. None without a checkout to read, and none
 * when landq.conf sits in a checkout's own `tooling/land-queue`: the file beside it is that checkout's, never a copy.
 */
export const readLauncherCopy = Effect.fn('landing launcher read')(function* (config: QueueConfig) {
  if (Option.isNone(config.checkout)) return Option.none<LauncherCopy>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const folder = path.dirname(path.resolve(config.conf))
  if (folder.endsWith('/tooling/land-queue')) return Option.none<LauncherCopy>()
  const read = (file: string) => fs.readFileString(file).pipe(Effect.option)
  const file = path.join(folder, 'landq.sh')
  const text = yield* read(path.join(config.checkout.value, 'tooling/land-queue/landq.sh'))
  if (Option.isNone(text) || text.value.trim() === '') return Option.none<LauncherCopy>()
  const copy = yield* read(file)

  return Option.some<LauncherCopy>({
    file,
    text: text.value,
    state: Option.match(copy, { onNone: () => 'missing', onSome: found => (found === text.value ? 'current' : 'outdated') }),
  })
})

/**
 * Puts the versioned launcher in place by a rename, so a shell still reading the old file keeps it; the replaced one stays
 * beside it as `landq.sh.bak-<epoch>`, since a person may have edited it. Answers the kept file's path, none when there was none.
 */
export const installLauncher = Effect.fn('landing launcher install')(function* (copy: LauncherCopy) {
  const fs = yield* FileSystem.FileSystem
  const seconds = Math.floor((yield* Clock.currentTimeMillis) / 1000)
  const kept = `${copy.file}.bak-${String(seconds)}`
  if (copy.state === 'outdated') yield* fs.copyFile(copy.file, kept)
  const next = `${copy.file}.next-${String(seconds)}`
  yield* fs.writeFileString(next, copy.text)
  yield* fs.chmod(next, 0o755)
  yield* fs.rename(next, copy.file)

  return copy.state === 'outdated' ? Option.some(kept) : Option.none<string>()
})
