import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { type QueueConfig, QueueConfigRules } from '../src/landing-config.ts'
import { installScripts, readScripts } from '../src/landing-scripts-read.ts'
import { installLauncher, LandingScripts, readLauncherCopy } from '../src/landing-scripts.ts'
import { answeredPrograms } from './answered-programs.ts'
import { deployLanderIn } from './deploy-lander-fake.ts'

/** The scripts a landing queue installs and compares by itself (owner, 2026-12-24: no unversioned script drives anything). */

const host = (name: string, command: string) => ({ name, ssh: `${name}.invalid`, config: `/${name}/lander.conf`, command })

const configAt = (conf: string, text: string) => {
  const decoded = QueueConfigRules.decode(conf, text, () => Option.none())
  if (QueueConfigRules.problem(decoded)) throw new Error(decoded.message)

  return decoded
}

/** A checkout holding the versioned launcher, and a fleet folder with landq.conf beside `copy`, when there is one. */
const launcher = (copy: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-launcher-copy-' })
    const [checkout, fleet] = [path.join(root, 'checkout'), path.join(root, 'fleet')]
    yield* fs.makeDirectory(path.join(checkout, 'tooling/land-queue'), { recursive: true })
    yield* fs.makeDirectory(fleet, { recursive: true })
    yield* fs.writeFileString(path.join(checkout, 'tooling/land-queue/landq.sh'), 'new\n')
    if (copy !== undefined) yield* fs.writeFileString(path.join(fleet, 'landq.sh'), copy)
    const text = `fleet=${fleet}\ncheckout=${checkout}\nhost m1,config=/m1/lander.conf,cmd=bash /m1/land-git.sh\n`

    return { fs, path, checkout, fleet, text, config: configAt(path.join(fleet, 'landq.conf'), text) }
  })

describe('landing scripts', () => {
  // Planted fault: comparing every `.sh` would replace a host's own land command with land-git.sh.
  it('names only the hosts whose land command runs a versioned script', () => {
    const hosts = [host('m1', 'bash /m1/land-git.sh'), host('own', 'bash /o/my-land.sh'), host('other', 'bash /p/land-project.sh')]
    assert.strictEqual(LandingScripts.specs(hosts), 'm1,ssh=m1.invalid,dest=/m1/land-git.sh other,ssh=other.invalid,dest=/p/land-project.sh')
  })

  // Planted fault: reading any reason as "outdated" would send an install to a host that does not answer.
  it('says which hosts are current, outdated, missing or unreachable, and installs only on the middle two', () => {
    const drift = LandingScripts.drift(
      [
        `main ${'a'.repeat(64)} land-git.sh`,
        'ok m1',
        'skip cachy: land-git.sh bbbbbbbbbbbb != main aaaaaaaaaaaa',
        'skip fresh: cannot read the sha256 of /f/land-git.sh',
        'skip gone: unreachable',
      ].join('\n'),
      0,
    )
    const states = ['m1', 'cachy', 'fresh', 'gone'].map(name => LandingScripts.state(drift.reasons.get(name) ?? ''))
    assert.deepStrictEqual(states, ['current', 'outdated', 'missing', 'unreachable'])
    assert.deepStrictEqual(
      ['m1', 'cachy', 'fresh', 'gone'].filter(name => LandingScripts.repairs(drift.reasons.get(name) ?? '')),
      ['cachy', 'fresh'],
    )
    assert.deepStrictEqual([drift.stale, drift.broken], [false, false])
  })

  // Planted fault: overwriting in place loses the edits a person made to the copy.
  it.effect('updates the landq.sh beside landq.conf and keeps the replaced one', () =>
    Effect.gen(function* () {
      const t = yield* launcher('old\n')
      const copy = Option.getOrThrow(yield* readLauncherCopy(t.config))
      assert.strictEqual(copy.state, 'outdated')
      const kept = Option.getOrThrow(yield* installLauncher(copy))
      assert.strictEqual(yield* t.fs.readFileString(kept), 'old\n')
      assert.strictEqual(yield* t.fs.readFileString(t.path.join(t.fleet, 'landq.sh')), 'new\n')
      assert.strictEqual(Option.getOrThrow(yield* readLauncherCopy(t.config)).state, 'current')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Planted fault: without the folder rule a checkout's own tracked file is rewritten from another checkout.
  it.effect("says when the copy is missing, and never touches a checkout's own launcher", () =>
    Effect.gen(function* () {
      const t = yield* launcher(undefined)
      assert.strictEqual(Option.getOrThrow(yield* readLauncherCopy(t.config)).state, 'missing')
      const own = configAt(t.path.join(t.checkout, 'tooling/land-queue/landq.conf'), t.text)
      assert.isTrue(Option.isNone(yield* readLauncherCopy(own)))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

/** Three landers and a host that never lands, against the fake: m1 is current, spare is not, own runs its own script. */
const fleet = Effect.gen(function* () {
  const t = yield* launcher('old\n')
  const deployLander = t.path.join(t.fleet, 'deploy-lander.mjs')
  yield* t.fs.writeFileString(deployLander, '')
  yield* t.fs.writeFileString(t.path.join(t.fleet, 'sha-m1'), 'a'.repeat(64))
  const lines = [
    'never=shard',
    'host spare,ssh=spare.invalid,config=/s/lander.conf,cmd=bash /s/land-git.sh',
    'host own,ssh=own.invalid,config=/o/lander.conf,cmd=bash /o/my-land.sh',
    'host shard,ssh=shard.invalid,config=/x/lander.conf,cmd=bash /x/land-git.sh',
  ]
  const config: QueueConfig = { ...configAt(t.path.join(t.fleet, 'landq.conf'), `${t.text}${lines.join('\n')}\n`), deployLander }
  const spawner = yield* answeredPrograms({ node: deployLanderIn(t.fs, t.path, t.fleet) })
  /** The effect with Node answered by the fake. */
  const ask = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, ChildProcessSpawner.ChildProcessSpawner, spawner)

  return {
    ...t,
    states: ask(Effect.map(readScripts(config), rows => rows.map(row => [row.host, row.script, row.state]))),
    install: (hosts?: ReadonlyArray<string>) => ask(installScripts({ config, ...(hosts === undefined ? {} : { hosts }) })),
  }
})

describe('landing scripts asked for', () => {
  // Planted fault: comparing only until one lander is current hides the spare one that is out of date.
  it.effect('names each host that is out of date and updates it, with the launcher, but never a host with its own land command', () =>
    Effect.gen(function* () {
      const t = yield* fleet
      assert.deepStrictEqual(yield* t.states, [
        ['m1', 'land-git.sh', 'current'],
        ['spare', 'land-git.sh', 'outdated'],
        ['own', 'my-land.sh', 'own'],
        [null, 'landq.sh', 'outdated'],
      ])
      const file = t.path.join(t.fleet, 'landq.sh')
      assert.deepStrictEqual(yield* t.install(), {
        installed: [
          { host: 'spare', path: '/s/land-git.sh' },
          { host: null, path: file },
        ],
        skipped: [],
      })
      assert.strictEqual(yield* t.fs.readFileString(t.path.join(t.fleet, 'deploys')), 'spare,ssh=spare.invalid,dest=/s/land-git.sh\n')
      assert.deepStrictEqual(
        (yield* t.states).map(row => row[2]),
        ['current', 'current', 'own', 'current'],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Planted fault: trusting the install's exit code reports the busy lander as updated.
  it.effect('leaves a lander with a gate running and says why, and leaves the launcher when only a host was named', () =>
    Effect.gen(function* () {
      const t = yield* fleet
      yield* t.fs.writeFileString(t.path.join(t.fleet, 'busy-spare'), '')
      assert.deepStrictEqual(yield* t.install(['spare']), {
        installed: [],
        skipped: [{ host: 'spare', why: 'its gate is running' }],
      })
      assert.strictEqual(yield* t.fs.readFileString(t.path.join(t.fleet, 'landq.sh')), 'old\n')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Planted fault: leaving out the hosts that did not answer reads as "every host is current".
  it.effect('names a host that does not answer, and still updates the others', () =>
    Effect.gen(function* () {
      const t = yield* fleet
      yield* t.fs.writeFileString(t.path.join(t.fleet, 'gone-m1'), '')
      assert.deepStrictEqual((yield* t.states)[0], ['m1', 'land-git.sh', 'unreachable'])
      const done = yield* t.install()
      assert.deepStrictEqual(done.skipped, [{ host: 'm1', why: 'unreachable' }])
      assert.deepStrictEqual(
        done.installed.map(row => row.host),
        ['spare', null],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a name landq.conf does not hold, and one that never lands, with the names it takes', () =>
    Effect.gen(function* () {
      const t = yield* fleet
      const error = yield* Effect.flip(t.install(['shard', 'nobody']))
      assert.strictEqual(error.message, 'no lander is named shard, nobody')
      assert.include(error.hint, 'm1, spare, own')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
