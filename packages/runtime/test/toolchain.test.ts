import { boundedOutput } from '@maocode/kernel/bounded-output'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { DoctorFinding } from '../src/doctor-contracts.ts'
import { Toolchain } from '../src/toolchain.ts'

/** What a tool prints when nothing above its cwd says otherwise: the version this machine has. */
const machineVersion = '9.9.9'

/** The version the directory the tool stands in pins. */
const pinnedVersion = '12.9.0'

/**
 * A stand-in for a tool that answers `--version` per directory, the way pnpm's `manage-package-manager-versions`
 * re-executes the `packageManager` the directory it stands in pins: it climbs from its cwd to the first
 * `package.json` that names one and prints that pin, and the machine's own version when no manifest says otherwise.
 */
const versionPerDirectory = `#!/bin/sh
directory=$PWD
while :; do
  if [ -f "$directory/package.json" ]; then
    pinned=$(sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"pnpm@\\([0-9][0-9.]*\\)".*/\\1/p' "$directory/package.json")
    if [ -n "$pinned" ]; then
      echo "$pinned"
      exit 0
    fi
  fi
  if [ "$directory" = "/" ]; then
    break
  fi
  directory=$(dirname "$directory")
done
echo ${machineVersion}`

/** The `tools` finding a running machine answers: no fixture binary, the real `node`, `pnpm`, `git` and `jj`. */
const readHere = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Toolchain.read({ spawner: Option.some(spawner) })
})

const findingOf = (overrides: Partial<Parameters<typeof Toolchain.finding>[0][number]>) => ({
  tool: 'git',
  minimum: '2.45.0',
  why: 'agents run git in a user repository',
  upgrade: 'upgrade git through this machine package manager',
  required: false,
  state: 'installed' as const,
  version: '2.56.0',
  ...overrides,
})

describe('toolchain requirements', () => {
  it('orders versions numerically, not as text', () => {
    assert.isBelow(Toolchain.compareVersions('2.43.0', '2.45.0'), 0)
    assert.strictEqual(Toolchain.compareVersions('2.45.0', '2.45.0'), 0)
    assert.isAbove(Toolchain.compareVersions('10.0.0', '9.9.9'), 0)
    assert.isAbove(Toolchain.compareVersions('24.11.1', '24.11.0'), 0)
    assert.isBelow(Toolchain.compareVersions('0.9.0', '0.10.0'), 0, 'a minor is a number')
  })

  it('reads the version out of the banner each tool prints', () => {
    assert.strictEqual(Option.getOrNull(Toolchain.parseVersion('git version 2.43.0.windows.1')), '2.43.0')
    assert.strictEqual(Option.getOrNull(Toolchain.parseVersion('v24.11.1')), '24.11.1')
    assert.strictEqual(Option.getOrNull(Toolchain.parseVersion('jj 0.46.0')), '0.46.0')
    assert.strictEqual(Option.getOrNull(Toolchain.parseVersion('12.23.0\n')), '12.23.0')
    assert.isTrue(Option.isNone(Toolchain.parseVersion('command not found')), 'a banner with no version is no version')
    assert.isTrue(Option.isNone(Toolchain.parseVersion('')), 'empty output is no version')
  })

  it.effect('is one manifest, and its floors are the ones the repository already declares', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* path.fromFileUrl(new URL('../../../package.json', import.meta.url))
      const manifest = Schema.decodeUnknownSync(Schema.Struct({ engines: Schema.Struct({ node: Schema.String }), packageManager: Schema.String }))(
        JSON.parse(yield* fs.readFileString(root)),
      )
      const floorOf = (tool: string) => Toolchain.requirements.find(requirement => requirement.tool === tool)?.minimum
      // `engines.node` is a range (`>=24.11.0`): the floor is the version it names.
      assert.strictEqual(floorOf('node'), manifest.engines.node.replace(/^[^\d]*/u, ''))
      assert.strictEqual(floorOf('pnpm'), manifest.packageManager.replace(/^pnpm@/u, ''))
      // `git` is what the fleet incident hit and `jj` is what the workspace plugin drives.
      assert.strictEqual(floorOf('git'), '2.45.0')
      assert.strictEqual(floorOf('jj'), '0.46.0')
      for (const requirement of Toolchain.requirements) {
        assert.isAbove(requirement.why.length, 0, `${requirement.tool} says why its floor exists`)
        assert.isAbove(requirement.upgrade.length, 0, `${requirement.tool} says how to upgrade it`)
        assert.match(requirement.minimum, /^\d+\.\d+\.\d+$/u, `${requirement.tool} declares a comparable floor`)
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('reports every tool as new enough when each one meets its floor', () => {
    const finding = Toolchain.finding([
      findingOf({ tool: 'node', minimum: '24.11.0', required: true, version: '24.21.0' }),
      findingOf({}),
      findingOf({ tool: 'jj', minimum: '0.46.0', version: '0.46.0' }),
    ])
    assert.strictEqual(finding.status, 'ok')
    assert.isNull(finding.hint)
    assert.include(finding.summary, 'node 24.21.0')
    assert.include(finding.summary, 'git 2.56.0')
    assert.include(finding.summary, 'jj 0.46.0')
  })

  it('names an optional tool that is below its floor as a warning with its floor, its why and its upgrade', () => {
    const finding = Toolchain.finding([findingOf({ tool: 'node', minimum: '24.11.0', required: true, version: '24.21.0' }), findingOf({ version: '2.43.0' })])
    assert.strictEqual(finding.status, 'warn')
    assert.include(finding.summary, 'git 2.43.0 is below 2.45.0')
    assert.include(finding.hint ?? '', 'agents run git in a user repository')
    assert.include(finding.hint ?? '', 'upgrade git through this machine package manager')
  })

  it('fails on a required tool that is missing or below its floor, and never calls an absent optional tool a problem', () => {
    const missingNode = Toolchain.finding([findingOf({ tool: 'node', minimum: '24.11.0', required: true, state: 'missing', version: null })])
    assert.strictEqual(missingNode.status, 'fail')
    assert.include(missingNode.summary, 'node is not installed')
    assert.include(missingNode.hint ?? '', 'node')

    const belowPnpm = Toolchain.finding([findingOf({ tool: 'pnpm', minimum: '12.23.0', required: true, version: '10.5.0' })])
    assert.strictEqual(belowPnpm.status, 'fail')

    const noJj = Toolchain.finding([
      findingOf({ tool: 'node', minimum: '24.11.0', required: true, version: '24.21.0' }),
      findingOf({ tool: 'jj', minimum: '0.46.0', state: 'missing', version: null }),
    ])
    assert.strictEqual(noJj.status, 'ok', 'a machine that never uses jj is not broken')
    assert.include(noJj.summary, 'jj is not installed')
  })

  /**
   * The reporter's Mac: the first `pnpm` on `PATH` is a stale 12.0.0, while `pnpm --version` prints the `packageManager`
   * pin because pnpm re-executes it inside a project. The finding is true either way, so its hint has to say where the
   * number came from and what to replace, or it reads as the check lying about a version the user just ran.
   */
  it('tells a below-floor pnpm that the check read the first pnpm on PATH, and that packageManager only switches inside a project', () => {
    const pnpm = Toolchain.requirements.find(requirement => requirement.tool === 'pnpm')
    assert.isDefined(pnpm, 'the manifest carries the pnpm row this check reads')
    if (pnpm === undefined) return
    const finding = Toolchain.finding([{ ...pnpm, state: 'installed', version: '12.0.0' }])
    const hint = finding.hint ?? ''
    assert.strictEqual(finding.status, 'fail')
    assert.include(finding.summary, 'pnpm 12.0.0 is below 12.23.0')
    assert.include(hint, 'the first `pnpm` on `PATH`', 'the hint names the binary a shell would run, which is what the check read')
    assert.include(hint, '`packageManager`', 'the hint names what makes `pnpm --version` disagree')
    assert.include(hint, 'inside a project', 'the hint says the pin only takes effect in a project')
    assert.include(hint, 'corepack install -g pnpm@12.23.0', 'the hint still names a command to run')
  })

  it('cannot read a tool that fails to print a version', () => {
    const unreadable = Toolchain.finding([findingOf({ tool: 'node', minimum: '24.11.0', required: true, state: 'unreadable', version: null })])
    assert.strictEqual(unreadable.status, 'fail')
    assert.include(unreadable.summary, 'node')
    assert.include(unreadable.hint ?? '', 'node --version')
  })

  it.effect('reads the toolchain of the machine it runs on: node, pnpm, git and jj, each with the floor it declares', () =>
    Effect.gen(function* () {
      const finding = yield* readHere
      assert.strictEqual(finding.check, 'tools')
      const named = (text: string) => Toolchain.requirements.filter(requirement => text.includes(requirement.tool))
      // A host that meets every floor lists each tool with the version it printed; a host below one names that tool with
      // the floor it misses, so either way this machine's own answer is what the finding says, never a canned one.
      assert.isAbove(named(finding.summary).length, 0, 'the summary names the tools it read on this machine')
      if (finding.status === 'ok') assert.strictEqual(named(finding.summary).length, Toolchain.requirements.length)
      // The floors this machine's tools are held to are the manifest's, not a copy of them.
      assert.isTrue(finding.status === 'ok' || finding.status === 'warn' || finding.status === 'fail')
      if (finding.status !== 'ok') {
        assert.isAbove(finding.hint?.length ?? 0, 0, 'a problem says what to do next')
        for (const requirement of named(finding.summary)) assert.include(finding.hint ?? '', requirement.tool)
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('skips when this host cannot spawn a process, instead of calling every tool missing', () =>
    Effect.gen(function* () {
      const finding: DoctorFinding = yield* Toolchain.read({ spawner: Option.none() })
      assert.strictEqual(finding.status, 'skipped')
      assert.include(finding.summary, 'cannot spawn')
      assert.isNull(finding.hint)
    }),
  )

  /**
   * The bug the reporter hit: pnpm re-executes the `packageManager` the cwd pins, so `pnpm --version` answers per
   * directory, and a probe that inherits the caller's cwd measures whatever project `mao doctor` was started in — the
   * reporter's Mac read the shim's own `12.0.0`, this checkout read the `12.9.0` of a scratch project. A real child
   * process in a real directory, because the seam is the child's cwd.
   */
  it.effect('answers the tool this machine has, not the `packageManager` of the directory it is started from', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-toolchain-' })
      const script = path.join(scratch, 'version-per-directory.sh')
      yield* fs.writeFileString(script, versionPerDirectory)
      const pinned = path.join(scratch, 'pinned')
      yield* fs.makeDirectory(pinned)
      yield* fs.writeFileString(path.join(pinned, 'package.json'), `{"name":"pinned","packageManager":"pnpm@${pinnedVersion}"}\n`)

      // By hand, in the pinned directory, the tool answers the pin: that is the seam the caller's cwd opens, and not a
      // tool that failed to answer.
      const byHand = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(ChildProcess.make('sh', [script], { cwd: pinned }))
          const out = boundedOutput({ maxBytes: 4096 })
          const [exitCode, stdout] = yield* Effect.all([handle.exitCode, out.capture(handle.stdout)], { concurrency: 'unbounded' })
          return { exitCode: Number(exitCode), stdout }
        }),
      )
      assert.strictEqual(byHand.exitCode, 0, byHand.stdout)
      assert.strictEqual(byHand.stdout.trim(), pinnedVersion, 'the stand-in answers its cwd the way pnpm does')

      const finding = yield* Toolchain.read({
        spawner: Option.some(spawner),
        requirements: [
          {
            tool: 'sh',
            minimum: machineVersion,
            required: true,
            why: 'a probe reads the tool this machine has',
            upgrade: 'nothing to upgrade in a stand-in',
            versionArgs: [script],
          },
        ],
      })

      assert.strictEqual(finding.status, 'ok', finding.summary)
      assert.include(finding.summary, `sh ${machineVersion}`, 'the row is the version this machine has')
      assert.notInclude(finding.summary, pinnedVersion, 'the pin of the directory the probe stands in is not a tool version')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
