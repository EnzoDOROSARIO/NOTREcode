import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { PackageManagerName } from '../src/contracts.ts'
import { ToolchainFix } from '../src/fix.ts'
import { type Installer, ToolInstaller } from '../src/installer.ts'
import { ToolchainOperations } from '../src/operations.ts'
import type { ToolRow } from '../src/toolchain.ts'

type PackageManager = typeof PackageManagerName.Type

/**
 * One host whose only `PATH` entry is a fixture `bin`: each tool there is a link into the tree its manager installs
 * into (`nix/store/<hash>-git/bin/git`, `Cellar/git/2.43.0/bin/git`, …) or a plain file an owner query claims, and the
 * owner queries are fixture scripts too, so the real machine's dpkg or pacman never answers. A spawn reads the process's
 * `PATH`, set until the release puts the host's back; the lookup of the executable reads `PATH` through the config
 * provider, which `onHost` hands the fixture's, because the default one keeps the first environment it read.
 */
const fixtureHost = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-toolchain-installer-' }))
  const bin = path.join(root, 'bin')
  yield* fs.makeDirectory(bin, { recursive: true })
  const script = (file: string, body: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* fs.writeFileString(file, `#!/bin/sh\n${body}\n`)
      yield* fs.chmod(file, 0o755)
    })
  const hostPath = process.env.PATH ?? ''
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      process.env.PATH = bin
    }),
    () =>
      Effect.sync(() => {
        process.env.PATH = hostPath
      }),
  )

  return {
    root,
    bin,
    /** `bin/<tool>` as a link to `<root>/<tree>`, the way a manager links its install onto `PATH`. */
    onHost: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.provideService(effect, ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: { PATH: bin } })),
    linked: (tool: string, tree: string, version = '1.0.0') =>
      Effect.gen(function* () {
        const target = path.join(root, tree)
        yield* script(target, `echo ${version}`)
        yield* fs.symlink(target, path.join(bin, tool))

        return target
      }),
    /** A package manager that only answers `--version`, so the host has it and nothing it would run ever runs. */
    manager: (name: string) =>
      script(path.join(bin, name), `if [ "$1" = --version ]; then echo '${name} 1.0.0'; exit 0; fi\necho "${name} must not run" >&2\nexit 2`),
    /** `bin/<tool>` as a plain file, which only an owner query can claim. */
    plain: (tool: string) => Effect.as(script(path.join(bin, tool), 'echo 1.0.0'), path.join(bin, tool)),
    /** An owner query that claims exactly `file` with `answer`, exit 1 for anything else. */
    query: (command: string, file: string, answer: string) =>
      script(path.join(bin, command), `if [ "$2" = "${file}" ]; then echo "${answer}"; exit 0; fi\necho "not owned: $2" >&2\nexit 1`),
  }
})

const detectOn =
  (host: { readonly onHost: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R> }) => (tool: string, managers: ReadonlyArray<PackageManager>) =>
    host.onHost(Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, spawner => ToolInstaller.detect({ spawner, tool, installed: false, managers })))

const gitBelow: ToolRow = {
  tool: 'git',
  minimum: '2.45.0',
  why: 'agents run git in a user repository',
  upgrade: 'upgrade git through this machine package manager',
  required: false,
  state: 'installed',
  version: '2.43.0',
}

describe('who installed a tool', () => {
  it.effect('reads the manager from the tree the executable resolves into', () =>
    Effect.gen(function* () {
      const host = yield* fixtureHost
      const detect = detectOn(host)
      const cases: ReadonlyArray<readonly [string, string, PackageManager | null, string]> = [
        ['git', 'nix/store/0abc-git-2.43.0/bin/git', 'nix', 'resolves into the nix store'],
        ['jj', 'opt/homebrew/Cellar/jj/0.30.0/bin/jj', 'brew', "resolves into Homebrew's Cellar"],
        ['node', 'fnm/node-versions/v22.0.0/installation/bin/node', 'fnm', 'resolves into an fnm Node install'],
        ['pnpm', 'node/lib/node_modules/corepack/dist/pnpm.js', 'corepack', 'is a corepack shim'],
        ['volta-node', '.volta/tools/image/node/22.0.0/bin/node', 'volta', "resolves into volta's tools"],
        ['npm-pnpm', 'fnm/node-versions/v22.0.0/installation/lib/node_modules/pnpm/bin/pnpm.cjs', null, 'is an npm global install'],
        ['cargo-jj', '.cargo/bin/jj', 'cargo', 'is a cargo install'],
      ]
      for (const [tool, tree, manager, says] of cases) {
        const target = yield* host.linked(tool, tree)
        const installer = yield* detect(tool, [])
        assert.strictEqual(installer.manager, manager, `${tool} → ${tree}`)
        assert.strictEqual(installer.path, target, `${tool} names the file the link resolves to`)
        assert.include(installer.evidence, says)
        assert.include(installer.evidence, `${host.bin}/${tool} → ${target}`, 'the evidence names the PATH entry and where it leads')
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('calls a link from a nix profile a profile link, not just a store path', () => {
    const installer = Option.getOrThrow(ToolInstaller.fromPath({ onPath: '/etc/profiles/per-user/alex/bin/git', real: '/nix/store/0abc-git-2.43.0/bin/git' }))
    assert.strictEqual(installer.manager, 'nix')
    assert.include(installer.evidence, 'is a nix profile link into the nix store')
    assert.isTrue(Option.isNone(ToolInstaller.fromPath({ onPath: '/usr/bin/git', real: '/usr/bin/git' })), 'a system path names no manager')
  })

  it.live('asks the system manager this host has who owns a file in the system tree', () =>
    Effect.gen(function* () {
      const host = yield* fixtureHost
      const detect = detectOn(host)
      const git = yield* host.plain('git')
      yield* host.query('dpkg', git, `git: ${git}`)
      yield* host.query('pacman', git, `${git} is owned by git 2.47.1-1`)
      yield* host.query('rpm', git, 'git-core-2.47.1-1.fc41.x86_64')
      const apt = yield* detect('git', ['apt-get'])
      assert.deepStrictEqual(apt, { manager: 'apt-get', path: git, evidence: `\`dpkg -S ${git}\` answers \`git: ${git}\`` })
      assert.strictEqual((yield* detect('git', ['pacman'])).manager, 'pacman')
      assert.include((yield* detect('git', ['pacman'])).evidence, 'is owned by git 2.47.1-1')
      assert.strictEqual((yield* detect('git', ['dnf'])).manager, 'dnf')
      // dpkg is on PATH, but a host without apt-get is not asked: the query belongs to the manager it has.
      const none = yield* detect('git', ['brew'])
      assert.deepStrictEqual(none, { manager: null, path: git, evidence: `no package manager claims ${git}` })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('says unknown when no query claims the file, and absent when PATH has no such tool', () =>
    Effect.gen(function* () {
      const host = yield* fixtureHost
      const detect = detectOn(host)
      const jj = yield* host.plain('jj')
      yield* host.query('dpkg', '/somewhere/else', 'other: /somewhere/else')
      assert.deepStrictEqual(yield* detect('jj', ['apt-get']), { manager: null, path: jj, evidence: `no package manager claims ${jj}` })
      assert.deepStrictEqual(yield* detect('git', ['apt-get']), {
        manager: null,
        path: null,
        evidence: 'git is not on PATH, so no package manager installed it here',
      })
      // A tool that answered --version yet is on no PATH entry this process reads is not called absent.
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      assert.strictEqual(
        (yield* host.onHost(ToolInstaller.detect({ spawner, tool: 'git', installed: true, managers: [] }))).evidence,
        'the git that answered --version is on no PATH entry this process reads',
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('the step an upgrade picks', () => {
  const installer = (manager: PackageManager | null, evidence: string): Installer => ({ manager, path: '/fixture/bin/git', evidence })
  const planWith = (managers: ReadonlyArray<PackageManager>, by: Installer) => Option.getOrThrow(ToolchainFix.plan({ row: gitBelow, managers, installer: by }))

  it('is the installer’s own step, first, even when the fixed order puts another manager ahead', () => {
    const plan = planWith(
      ['nix', 'brew', 'apt-get'],
      installer('brew', "/fixture/bin/git → /opt/homebrew/Cellar/git/2.43.0/bin/git resolves into Homebrew's Cellar"),
    )
    assert.deepInclude(plan.choice, { manager: 'brew', basis: 'installer', path: '/fixture/bin/git' })
    assert.include(plan.choice.why, "resolves into Homebrew's Cellar, so brew raises the git on PATH")
    assert.deepStrictEqual(
      plan.steps.map(step => step.manager),
      ['brew', 'nix', 'apt-get'],
      'the chosen step first, the rest in the fixed order',
    )
  })

  it('stays the installer’s when it needs root, so the old binary is the one replaced', () => {
    const plan = planWith(['brew', 'apt-get'], installer('apt-get', '`dpkg -S /usr/bin/git` answers `git: /usr/bin/git`'))
    assert.deepInclude(plan.choice, { manager: 'apt-get', basis: 'installer' })
    assert.isTrue(plan.steps[0]?.needsRoot)
  })

  it('falls back to the fixed order when nothing says who installed it, and says so', () => {
    const plan = planWith(['nix', 'brew', 'apt-get'], installer(null, 'no package manager claims /fixture/bin/git'))
    assert.deepInclude(plan.choice, { manager: 'nix', basis: 'preference' })
    assert.include(plan.choice.why, "no package manager claims /fixture/bin/git: nix is this host's first manager in the fixed order that needs no root")
  })

  it('falls back when the installer cannot raise it here, naming why and the PATH order that then matters', () => {
    const absent = planWith(['nix', 'apt-get'], installer('brew', "resolves into Homebrew's Cellar"))
    assert.deepInclude(absent.choice, { manager: 'nix', basis: 'preference' })
    assert.include(absent.choice.why, 'but brew is not on this host')
    assert.include(
      absent.choice.why,
      "nix is this host's first manager in the fixed order that needs no root, and its git must come before /fixture/bin/git on PATH",
    )
    const noRecipe = planWith(['corepack', 'brew'], installer('corepack', 'is a corepack shim'))
    assert.deepInclude(noRecipe.choice, { manager: 'brew', basis: 'preference' })
    assert.include(noRecipe.choice.why, 'but corepack has no recipe for git')
  })
})

describe('toolchain.plan on a host', () => {
  it.live('names brew for a git that resolves into the Cellar, though nix comes first in the fixed order', () =>
    Effect.gen(function* () {
      const host = yield* fixtureHost
      const cellar = yield* host.linked('git', 'opt/homebrew/Cellar/git/2.43.0/bin/git', 'git version 2.43.0')
      yield* host.manager('nix')
      yield* host.manager('brew')
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const plan = yield* host.onHost(ToolchainOperations.plan({ spawner: Option.some(spawner), project: null, upgrades: false }))
      assert.deepStrictEqual(plan.managers, ['nix', 'brew'])
      const git = plan.plans.find(each => each.tool === 'git')
      assert.deepInclude(git?.choice, { manager: 'brew', basis: 'installer', path: cellar })
      assert.include(git?.choice.why, `${host.bin}/git → ${cellar} resolves into Homebrew's Cellar, so brew raises the git on PATH`)
      assert.deepStrictEqual(
        git?.steps.map(step => step.command),
        [
          ['brew', 'upgrade', 'git'],
          ['nix', 'profile', 'install', 'nixpkgs#git'],
        ],
      )
      // node is absent, so nothing installed it: the fixed order decides, and the plan says why.
      const node = plan.plans.find(each => each.tool === 'node')
      assert.deepInclude(node?.choice, { manager: 'nix', basis: 'preference', path: null })
      assert.include(node?.choice.why, "node is not on PATH, so no package manager installed it here: nix is this host's first manager in the fixed order")
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
