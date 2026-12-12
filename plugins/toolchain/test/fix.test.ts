import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Option } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { ToolRow } from '../src/toolchain.ts'
import { type PackageManager, ToolchainFix } from '../src/fix.ts'

/** Every manager a plan can name, in this build's preference order: the package manager a host has first comes first. */
const everyManager: ReadonlyArray<PackageManager> = ['nix', 'brew', 'corepack', 'fnm', 'volta', 'cargo', 'apt-get', 'dnf', 'pacman', 'winget']

/** One manifest row as a machine could have answered it, for example the `git 2.43` the fleet incident hit. */
const rowOf = (overrides: Partial<ToolRow>): ToolRow => ({
  tool: 'git',
  minimum: '2.45.0',
  why: 'agents run git in a user repository',
  upgrade: 'upgrade git through this machine package manager',
  required: false,
  state: 'installed' as const,
  version: '2.56.0',
  ...overrides,
})

/** The plan a row gets on a host that has every manager, so a test can pick the step it means. */
const planOf = (row: ToolRow, managers: ReadonlyArray<PackageManager> = everyManager) => Option.getOrThrow(ToolchainFix.plan({ row, managers }))

const stepOf = (row: ToolRow, manager: PackageManager, managers: ReadonlyArray<PackageManager> = everyManager) =>
  planOf(row, managers).steps.find(step => step.manager === manager)

describe('toolchain fix plans', () => {
  it('gives the fixture git 2.43 row a plan for every package manager the machine has', () => {
    const row = rowOf({ version: '2.43.0' })
    const plan = planOf(row, ['nix', 'brew', 'apt-get'])
    assert.strictEqual(plan.tool, 'git')
    assert.strictEqual(plan.minimum, '2.45.0')
    assert.strictEqual(plan.state, 'below')
    assert.deepEqual(
      plan.steps.map(step => step.manager),
      ['nix', 'brew', 'apt-get'],
      'the host order is the plan order',
    )
    assert.deepEqual(stepOf(row, 'nix', ['nix', 'brew', 'apt-get'])?.command, ['nix', 'profile', 'install', 'nixpkgs#git'])
    assert.deepEqual(stepOf(row, 'brew', ['nix', 'brew', 'apt-get'])?.command, ['brew', 'upgrade', 'git'])
    assert.deepEqual(stepOf(row, 'apt-get', ['nix', 'brew', 'apt-get'])?.command, ['apt-get', 'install', '--only-upgrade', 'git'])
    // The recheck is the probe the doctor finding already runs, so the caller re-reads the row the same way.
    assert.deepEqual(plan.recheck, ['git', '--version'])
  })

  it('uses a manager’s install command for an absent tool and its upgrade command for one below the floor', () => {
    assert.deepEqual(stepOf(rowOf({ version: '2.43.0' }), 'brew')?.command, ['brew', 'upgrade', 'git'])
    assert.deepEqual(stepOf(rowOf({ state: 'missing', version: null }), 'brew')?.command, ['brew', 'install', 'git'])
    assert.deepEqual(stepOf(rowOf({ state: 'missing', version: null }), 'winget')?.command, ['winget', 'install', '--id', 'Git.Git', '--exact'])
    assert.deepEqual(stepOf(rowOf({ version: '2.43.0' }), 'winget')?.command, ['winget', 'upgrade', '--id', 'Git.Git', '--exact'])
  })

  it('pins the floor through the managers that take a version, instead of an unversioned package', () => {
    const pnpm = rowOf({ tool: 'pnpm', minimum: '12.23.0', required: true, version: '10.5.0' })
    assert.deepEqual(stepOf(pnpm, 'corepack')?.command, ['corepack', 'install', '-g', 'pnpm@12.23.0'])
    const node = rowOf({ tool: 'node', minimum: '24.11.0', required: true, state: 'missing', version: null })
    assert.deepEqual(stepOf(node, 'fnm')?.command, ['fnm', 'install', '24.11.0'])
    assert.deepEqual(stepOf(node, 'volta')?.command, ['volta', 'install', 'node@24.11.0'])
    assert.deepEqual(stepOf(pnpm, 'volta')?.command, ['volta', 'install', 'pnpm@12.23.0'])
    assert.deepEqual(stepOf(node, 'winget')?.command, ['winget', 'install', '--id', 'OpenJS.NodeJS', '--exact'])
  })

  it('says which steps need root, so the caller asks before elevating', () => {
    const row = rowOf({ version: '2.43.0' })
    assert.isTrue(stepOf(row, 'apt-get')?.needsRoot)
    assert.isTrue(stepOf(row, 'dnf')?.needsRoot)
    assert.isTrue(stepOf(row, 'pacman')?.needsRoot)
    assert.isFalse(stepOf(row, 'brew')?.needsRoot)
    assert.isFalse(stepOf(row, 'nix')?.needsRoot)
    assert.isFalse(stepOf(row, 'winget')?.needsRoot)
  })

  it('never names a shell, a pipe or a downloaded script', () => {
    const plans = [
      planOf(rowOf({ version: '2.43.0' })),
      planOf(rowOf({ tool: 'node', minimum: '24.11.0', required: true, state: 'missing', version: null })),
      planOf(rowOf({ tool: 'pnpm', minimum: '12.23.0', required: true, version: '10.5.0' })),
      planOf(rowOf({ tool: 'jj', minimum: '0.46.0', version: '0.30.0' })),
    ]
    const forbidden = ['sh', 'bash', 'zsh', '-c', '|', '&&', 'curl', 'wget']
    for (const plan of plans) {
      assert.isAbove(plan.steps.length, 0, `${plan.tool} has a step`)
      for (const step of plan.steps) {
        assert.isAbove(step.command.length, 0)
        for (const word of step.command) {
          assert.isAbove(word.length, 0, 'every argv word is a word')
          assert.notInclude(forbidden, word, `${plan.tool} via ${step.manager} runs argv, not a shell`)
        }
      }
    }
  })

  it('plans nothing for a row that meets its floor, one it cannot read, or a tool no recipe names', () => {
    assert.isTrue(Option.isNone(ToolchainFix.plan({ row: rowOf({}), managers: everyManager })))
    assert.isTrue(Option.isNone(ToolchainFix.plan({ row: rowOf({ state: 'unreadable', version: null }), managers: everyManager })))
    assert.isTrue(Option.isNone(ToolchainFix.plan({ row: rowOf({ tool: 'curl', version: '7.0.0' }), managers: everyManager })))
    // A manager the machine does not have is not a step: `brew` cannot install anything on a host without it.
    assert.isTrue(Option.isNone(ToolchainFix.plan({ row: rowOf({ version: '2.43.0' }), managers: ['corepack'] })))
  })

  it('plans only the rows that are a problem, keeping an absent optional tool out of the plan', () => {
    const plans = ToolchainFix.plans({
      rows: [
        rowOf({ tool: 'node', minimum: '24.11.0', required: true, version: '24.21.0' }),
        rowOf({ version: '2.43.0' }),
        rowOf({ tool: 'jj', minimum: '0.46.0', state: 'missing', version: null }),
      ],
      managers: everyManager,
    })
    assert.deepEqual(
      plans.map(plan => plan.tool),
      ['git'],
      'a machine that never uses jj has nothing to fix',
    )
  })

  it.effect('runs one step as an argv, never through a shell', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const outcome = yield* ToolchainFix.apply({ spawner, command: ['git', '--version'] })
      assert.strictEqual(outcome.exitCode, 0)
      assert.include(outcome.stdout, 'git version')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  // Live clock: the presence probe races a real 5 s timeout, so a frozen test clock would never let a hung manager go.
  it.live('reads the package managers this machine really has, in preference order', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const managers = yield* ToolchainFix.managers({ spawner })
      assert.deepEqual(
        managers,
        everyManager.filter(manager => managers.includes(manager)),
        'preference order, no duplicates',
      )
      // This machine always has a process service, so at least one manager answers here; a bare image with none is a
      // host `notre doctor` reports as unfixable, which the empty plan above already covers.
      for (const manager of managers) assert.include(everyManager, manager)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
