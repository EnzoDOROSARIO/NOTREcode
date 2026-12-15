import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { ConfigProvider, Effect, FileSystem, Option, Path, Ref } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { StoredPlan } from '../src/update-plans.ts'
import type { VersionRow } from '../src/version-contract.ts'
import { makeVersionUpdate } from '../src/version-update.ts'
import { accountsKernel } from './harness.ts'

/**
 * A CLI as this machine holds it: the row a real inventory read would have earned, and the executable its installer
 * rewrites. A Nix store path cannot be created in a test (`/nix/store` needs root and a daemon), so the rows are the
 * evidence — the installer each one runs is a real fixture on a scratch PATH, never brew or nix themselves.
 */
interface Installed {
  readonly provider: VersionRow['provider']
  readonly installOwner: VersionRow['installOwner']
  readonly version: string
  readonly resolvedPath: string
  /** The physical path the executable resolves to: what tells a Cellar from a Caskroom and a profile from a system. */
  readonly realPath: (root: string) => string
}

const installed: ReadonlyArray<Installed> = [
  {
    provider: 'claude',
    installOwner: 'brew',
    version: '2.1.314',
    resolvedPath: '{root}/home/u/bin/claude',
    realPath: root => `${root}/opt/homebrew/Cellar/claude-code/2.1.314/bin/claude`,
  },
  {
    provider: 'codex',
    installOwner: 'brew',
    version: '0.159.2',
    resolvedPath: '{root}/home/u/bin/codex',
    realPath: root => `${root}/opt/homebrew/Caskroom/codex/0.159.2/bin/codex`,
  },
  {
    provider: 'opencode',
    installOwner: 'nix',
    version: '1.2.0',
    resolvedPath: '{root}/home/u/.nix-profile/bin/opencode',
    realPath: () => `/nix/store/${'a'.repeat(32)}-opencode-1.2.0/bin/opencode`,
  },
  {
    provider: 'copilot',
    installOwner: 'nix',
    version: '1.0.98',
    resolvedPath: '/run/current-system/sw/bin/copilot',
    realPath: () => `/nix/store/${'b'.repeat(32)}-copilot-cli-1.0.98/bin/copilot`,
  },
  {
    provider: 'vibe',
    installOwner: 'binary',
    version: '1.4.0',
    resolvedPath: '{root}/home/u/bin/vibe',
    realPath: root => `${root}/home/u/.local/share/mistral-vibe/bin/vibe`,
  },
]

/** The version each provider's installer would leave behind: what a re-read after the run proves. */
const bumped = new Map<VersionRow['provider'], string>([
  ['claude', '2.1.500'],
  ['codex', '0.160.0'],
  ['opencode', '1.3.0'],
  ['copilot', '1.0.99'],
  ['vibe', '1.5.0'],
])

const rowOf = (install: Installed, version: string | undefined, root: string): VersionRow => ({
  provider: install.provider,
  executable: install.provider,
  resolvedPath: install.resolvedPath.replace('{root}', root),
  realPath: install.realPath(root),
  shadowedPaths: [],
  installedState: 'installed',
  ...(version === undefined ? {} : { version }),
  versionKind: 'semver',
  installOwner: install.installOwner,
  ownerEvidence: 'The scratch machine resolved this executable there.',
  latestState: 'offline',
  observedAt: 0,
  hint: 'Nothing to do.',
})

/**
 * A scratch machine and the update over it. `brew` and `nix` are fixture scripts on its PATH that record their exact
 * argv and install the version the test set for each CLI: the argv a plan prints is the argv one of them received.
 */
const machine = Effect.fnUntraced(function* (
  options: {
    readonly drivers?: ReadonlyArray<'brew' | 'nix'>
    /** Files of the Nix flake that configures this scratch machine, relative to it; `NH_FLAKE` names it when present. */
    readonly flake?: Readonly<Record<string, string>>
  } = {},
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-harness-kinds-' })
  const bin = path.join(root, 'bin')
  const versions = path.join(root, 'versions')
  const bump = path.join(root, 'bump')
  const log = path.join(root, 'installer.log')
  yield* Effect.forEach([bin, versions, bump], directory => fs.makeDirectory(directory, { recursive: true }), { concurrency: 1 })
  yield* fs.writeFileString(log, '')
  // Builtins only: the scratch PATH holds nothing else, so an installer that needed a second binary would fail here.
  const script = [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${log}'`,
    `for f in '${bump}'/*; do`,
    '  [ -f "$f" ] || continue',
    '  n=${f##*/}',
    `  IFS= read -r installed < "$f"`,
    `  printf '%s\\n' "$installed" > '${versions}'/"$n"`,
    'done',
    '',
  ].join('\n')
  yield* Effect.forEach(options.drivers ?? ['brew', 'nix'], driver => fs.writeFileString(path.join(bin, driver), script), { concurrency: 1 })
  yield* Effect.forEach(options.drivers ?? ['brew', 'nix'], driver => fs.chmod(path.join(bin, driver), 0o755), { concurrency: 1 })
  yield* Effect.forEach(installed, install => fs.writeFileString(path.join(versions, install.provider), `${install.version}\n`), { concurrency: 1 })
  yield* Effect.forEach(installed, install => fs.writeFileString(path.join(bump, install.provider), `${bumped.get(install.provider) ?? install.version}\n`), {
    concurrency: 1,
  })
  const flake = path.join(root, 'nixfiles')
  yield* Effect.forEach(
    Object.entries(options.flake ?? {}),
    ([file, text]) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.dirname(path.join(flake, file)), { recursive: true })
        yield* fs.writeFileString(path.join(flake, file), text)
      }),
    { concurrency: 1 },
  )
  const kept = yield* Ref.make<ReadonlyMap<string, StoredPlan>>(new Map())
  const plans = {
    keep: (entry: StoredPlan) => Ref.update(kept, all => new Map(all).set(entry.plan.planId, entry)),
    get: (planId: string) => Ref.get(kept).pipe(Effect.map(all => Option.fromUndefinedOr(all.get(planId)))),
  }
  // The inventory a real read of this machine would answer: the version each executable prints now, and the path
  // evidence above. Nothing here decides anything; the plan and the installer run for real over it.
  const inventory = {
    read: (input: { readonly providers?: ReadonlyArray<VersionRow['provider']> | undefined }) =>
      Effect.gen(function* () {
        const selected = input.providers === undefined ? installed : installed.filter(install => input.providers?.includes(install.provider) === true)
        return yield* Effect.forEach(
          selected,
          install =>
            fs.readFileString(path.join(versions, install.provider)).pipe(
              Effect.map(version => rowOf(install, version.trim(), root)),
              Effect.orElseSucceed(() => rowOf(install, undefined, root)),
            ),
          { concurrency: 1 },
        )
      }),
    fresh: (input: { readonly providers?: ReadonlyArray<VersionRow['provider']> | undefined }) => inventory.read(input),
    busy: () => false,
  }
  const update = makeVersionUpdate({
    inventory,
    plans,
    spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
    fs,
    path,
    managerTimeoutMs: 10_000,
    planTtlMs: 60_000,
  })
  const { kernel } = yield* accountsKernel()

  const onPath = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provide(
      effect,
      ConfigProvider.layer(ConfigProvider.fromUnknown(options.flake === undefined ? { PATH: bin, HOME: root } : { PATH: bin, HOME: root, NH_FLAKE: flake })),
    ).pipe(Effect.provideService(Kernel, kernel))
  return {
    root,
    flake,
    brew: path.join(bin, 'brew'),
    nix: path.join(bin, 'nix'),
    update,
    onPath,
    /** The argv each fixture installer received, one line per run. */
    ran: () => fs.readFileString(log).pipe(Effect.map(text => text.split('\n').filter(line => line.length > 0))),
    version: (provider: VersionRow['provider']) => fs.readFileString(path.join(versions, provider)).pipe(Effect.map(text => text.trim())),
  }
})

describe('harness update, by the install kind the inventory reports', () => {
  it.live(
    'plans a Homebrew Cellar upgrade with the formula the path names, and runs nothing from a preview',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine()
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['claude'] }))
          const claude = plan.targets.find(each => each.provider === 'claude')
          assert.include(claude, { state: 'ready', installOwner: 'brew', channel: 'homebrew cellar', manager: null })
          // The exact argv: the formula is one word, and no shell sees it.
          assert.deepEqual(claude?.argv, [machineUnderTest.brew, 'upgrade', 'claude-code'])
          assert.include(claude?.effects, 'Homebrew')
          assert.deepEqual(yield* machineUnderTest.ran(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'plans a Homebrew Cask upgrade with `--cask`, from the Caskroom path',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine()
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['codex'] }))
          const codex = plan.targets.find(each => each.provider === 'codex')
          assert.include(codex, { state: 'ready', channel: 'homebrew cask' })
          assert.deepEqual(codex?.argv, [machineUnderTest.brew, 'upgrade', '--cask', 'codex'])
          assert.deepEqual(yield* machineUnderTest.ran(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'plans `nix profile upgrade` for an install a user profile owns, named after its store package',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine()
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['opencode'] }))
          const opencode = plan.targets.find(each => each.provider === 'opencode')
          assert.include(opencode, { state: 'ready', installOwner: 'nix', channel: 'nix profile' })
          assert.deepEqual(opencode?.argv, [machineUnderTest.nix, 'profile', 'upgrade', 'opencode'])
          assert.deepEqual(yield* machineUnderTest.ran(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'keeps a NixOS or home-manager install manual, naming the configuration and the package to change',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine()
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['copilot'] }))
          const copilot = plan.targets.find(each => each.provider === 'copilot')
          assert.include(copilot, { state: 'manual' })
          assert.deepEqual(copilot?.argv, [])
          // A store path outside a user profile belongs to a configuration: rebuilding it is the step, not `nix profile`.
          assert.include(copilot?.hint, 'pkgs.copilot-cli')
          assert.include(copilot?.hint, 'home-manager switch')
          assert.notInclude(copilot?.hint, 'nix profile upgrade')
          assert.deepEqual(yield* machineUnderTest.ran(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'names the package pin of the flake that configures this machine, still running nothing',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine({
            flake: {
              'flake.nix': '{ outputs = _: { }; }\n',
              'packages/copilot-cli/default.nix': '{ stdenvNoCC }:\nstdenvNoCC.mkDerivation {\n  pname = "copilot-cli";\n  version = "1.0.98";\n}\n',
            },
          })
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['copilot'] }))
          const copilot = plan.targets.find(each => each.provider === 'copilot')
          assert.include(copilot, { state: 'manual' })
          assert.deepEqual(copilot?.argv, [])
          // The exact file and the version it pins now: the edit a person (or the fleet change) makes in that flake.
          assert.include(copilot?.hint, `${machineUnderTest.flake}/packages/copilot-cli/default.nix`)
          assert.include(copilot?.hint, '1.0.98')
          assert.include(copilot?.hint, 'home-manager switch')
          assert.notInclude(copilot?.hint, 'nix flake update')
          assert.deepEqual(yield* machineUnderTest.ran(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'names the flake input whose packages a module installs, and the lock update that moves it',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine({
            flake: {
              'flake.nix': '{ outputs = _: { }; }\n',
              'flake.lock': JSON.stringify({
                root: 'root',
                version: 7,
                nodes: { root: { inputs: { nixpkgs: 'nixpkgs', 'llm-agents': 'llm-agents' } }, nixpkgs: {}, 'llm-agents': {} },
              }),
              'modules/coding.nix': '{ inputs, pkgs, ... }:\n{\n  home.packages = [ inputs.llm-agents.packages.${pkgs.system}.copilot-cli pkgs.ripgrep ];\n}\n',
            },
          })
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['copilot'] }))
          const copilot = plan.targets.find(each => each.provider === 'copilot')
          assert.include(copilot, { state: 'manual' })
          assert.include(copilot?.hint, `nix flake update llm-agents --flake ${machineUnderTest.flake}`)
          assert.include(copilot?.hint, 'modules/coding.nix')
          assert.deepEqual(yield* machineUnderTest.ran(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'says the flake does not name the package when nothing in it does, instead of inventing an edit',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine({
            flake: { 'flake.nix': '{ outputs = _: { }; }\n', 'modules/other.nix': '{ pkgs, ... }: { home.packages = [ pkgs.copilot-cli-extra ]; }\n' },
          })
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['copilot'] }))
          const copilot = plan.targets.find(each => each.provider === 'copilot')
          assert.include(copilot, { state: 'manual' })
          assert.include(copilot?.hint, `nothing in ${machineUnderTest.flake} names copilot-cli`)
          assert.notInclude(copilot?.hint, 'nix flake update')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'keeps a standalone binary manual, with the page its release lives at',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine()
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['vibe'] }))
          const vibe = plan.targets.find(each => each.provider === 'vibe')
          assert.include(vibe, { state: 'manual' })
          assert.deepEqual(vibe?.argv, [])
          assert.include(vibe?.hint, 'standalone')
          assert.include(vibe?.hint, 'https://pypi.org/project/mistral-vibe/')
          assert.deepEqual(yield* machineUnderTest.ran(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'runs the approved Homebrew step once, and proves the new version by re-reading the executable',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine()
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['claude'] }))
          const report = yield* machineUnderTest.onPath(machineUnderTest.update.run({ planId: plan.planId }))
          const [outcome] = report.outcomes
          assert.include(outcome, { state: 'updated', verifiedVersion: '2.1.500', fromVersion: '2.1.314', exitCode: 0 })
          assert.deepEqual(yield* machineUnderTest.version('claude'), '2.1.500')
          // One run, with the argv the plan printed: brew is never handed a compound command.
          assert.deepEqual(yield* machineUnderTest.ran(), ['upgrade claude-code'])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'runs the approved Nix profile step once, and nothing else',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineUnderTest = yield* machine()
          const plan = yield* machineUnderTest.onPath(machineUnderTest.update.plan({ providers: ['opencode'] }))
          const report = yield* machineUnderTest.onPath(machineUnderTest.update.run({ planId: plan.planId }))
          assert.include(report.outcomes[0], { state: 'updated', verifiedVersion: '1.3.0', exitCode: 0 })
          assert.deepEqual(yield* machineUnderTest.ran(), ['profile upgrade opencode'])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'keeps the install manual when its own installer is not on this machine, naming the command to run',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const machineWithout = yield* machine({ drivers: [] })
          const plan = yield* machineWithout.onPath(machineWithout.update.plan({ providers: ['claude'] }))
          const claude = plan.targets.find(each => each.provider === 'claude')
          assert.include(claude, { state: 'manual' })
          assert.deepEqual(claude?.argv, [])
          assert.include(claude?.hint, 'brew upgrade claude-code')
          assert.include(claude?.hint, 'not on this machine')
          assert.deepEqual(yield* machineWithout.ran(), [])
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
