import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { parseCLI } from 'vitest/node'
import { TestSelectCore } from '@notrecode/project-checks/test-select'
import { scopeNames, scopePlan, scopes } from '../main.ts'

const root = new URL('../../../', import.meta.url).pathname.replace(/\/+$/u, '')

const folderOf = (file: string) => {
  const [first = file, second] = file.split('/')
  return first === 'apps' && second !== undefined ? `apps/${second}` : first
}

const ownersOf = (file: string) => scopeNames.filter(scope => scopes[scope].some(directory => file === directory || file.startsWith(`${directory}/`)))

describe('the test scopes', () => {
  it.effect('puts every file of the unit project in exactly one scope', () =>
    Effect.gen(function* () {
      const files = yield* TestSelectCore.unitFiles(root)
      assert.isAtLeast(files.length, 3_000, 'the unit project lists its test files')
      const problems = files.flatMap(file => {
        const owners = ownersOf(file)
        if (owners.length === 1) return []
        if (owners.length === 0) return [`${file}: no scope owns it; add ${folderOf(file)} to the scopes table in tooling/test-scope/main.ts`]
        return [`${file}: owned by ${owners.join(' and ')}; every unit file belongs to exactly one scope`]
      })
      assert.deepStrictEqual(problems, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('test-scope arguments', () => {
  const plugins = ['backlog', 'chat-bridge', 'models', 'threads']
  const filtersAfterFlags = (flags: ReadonlyArray<string>) => parseCLI(['vitest', 'run', ...flags], { allowUnknownOptions: true }).filter
  const plan = (...args: ReadonlyArray<string>) => scopePlan({ root: '/repo', args, plugins, fleet: false, ci: false, filtersAfterFlags })

  it('uses the scope folders as absolute prefix filters, and names only the plugin folders asked for', () => {
    assert.deepStrictEqual(plan('web'), { _tag: 'Run', filters: ['/repo/apps/web/'], flags: [] })
    assert.deepStrictEqual(plan('cli'), { _tag: 'Run', filters: ['/repo/apps/cli/'], flags: [] })
    assert.deepStrictEqual(plan('tui'), { _tag: 'Run', filters: ['/repo/apps/tui/'], flags: [] })
    assert.deepStrictEqual(plan('core'), { _tag: 'Run', filters: ['/repo/packages/'], flags: [] })
    assert.deepStrictEqual(plan('plugins'), { _tag: 'Run', filters: ['/repo/plugins/'], flags: [] })
    assert.deepStrictEqual(plan('tooling'), {
      _tag: 'Run',
      filters: [
        '/repo/tooling/',
        '/repo/verification/',
        '/repo/deploy/',
        '/repo/docs/',
        '/repo/poc/',
        '/repo/apps/chat-bridge-worker/',
        '/repo/apps/landing-store-worker/',
      ],
      flags: [],
    })
    assert.deepStrictEqual(plan('plugins', 'threads', 'backlog'), {
      _tag: 'Run',
      filters: ['/repo/plugins/threads/', '/repo/plugins/backlog/'],
      flags: [],
    })
  })

  it('refuses an unknown plugin name and names the closest existing one', () => {
    const answer = plan('plugins', 'bakclog')
    assert.strictEqual(answer._tag, 'Usage')
    if (answer._tag !== 'Usage') return
    assert.include(answer.message, 'unknown plugin `bakclog`')
    assert.include(answer.message, 'Did you mean backlog?')
    assert.include(answer.hint, 'pnpm test:plugins backlog')
  })

  it('drops a lone --, so pnpm and node --run pass names the same way', () => {
    assert.deepStrictEqual(plan('plugins', '--', 'threads'), {
      _tag: 'Run',
      filters: ['/repo/plugins/threads/'],
      flags: [],
    })
    assert.deepStrictEqual(plan('--', 'plugins', 'threads', 'backlog'), {
      _tag: 'Run',
      filters: ['/repo/plugins/threads/', '/repo/plugins/backlog/'],
      flags: [],
    })
  })

  it('passes flags that start with - to Vitest unchanged', () => {
    assert.deepStrictEqual(plan('tui', '--maxWorkers=2'), { _tag: 'Run', filters: ['/repo/apps/tui/'], flags: ['--maxWorkers=2'] })
    assert.deepStrictEqual(plan('plugins', 'threads', 'backlog', '--maxWorkers=2'), {
      _tag: 'Run',
      filters: ['/repo/plugins/threads/', '/repo/plugins/backlog/'],
      flags: ['--maxWorkers=2'],
    })
  })

  it('passes -t "some name" and --maxWorkers 2 through unchanged', () => {
    assert.deepStrictEqual(plan('tui', '-t', 'some name'), { _tag: 'Run', filters: ['/repo/apps/tui/'], flags: ['-t', 'some name'] })
    assert.deepStrictEqual(plan('tui', '--maxWorkers', '2'), { _tag: 'Run', filters: ['/repo/apps/tui/'], flags: ['--maxWorkers', '2'] })
  })

  it('refuses a plugin name written after the flags, naming the command with names first', () => {
    const bare = plan('plugins', '--coverage', 'threads')
    assert.strictEqual(bare._tag, 'Usage')
    if (bare._tag === 'Usage') {
      assert.strictEqual(bare.message, 'test-scope: `threads` comes after the flags')
      assert.strictEqual(bare.hint, 'Put plugin names before the flags: `pnpm test:plugins threads --coverage`.')
    }
    const mixed = plan('plugins', 'threads', '--coverage', 'backlog')
    assert.strictEqual(mixed._tag, 'Usage')
    if (mixed._tag === 'Usage') {
      assert.strictEqual(mixed.message, 'test-scope: `backlog` comes after the flags')
      assert.strictEqual(mixed.hint, 'Put plugin names before the flags: `pnpm test:plugins threads backlog --coverage`.')
    }
  })

  it('refuses a name written after the flags for a scope that takes no names', () => {
    const answer = plan('tui', '--coverage', 'apps/tui/test/example.test.ts')
    assert.strictEqual(answer._tag, 'Usage')
    if (answer._tag !== 'Usage') return
    assert.strictEqual(answer.message, 'test-scope: `apps/tui/test/example.test.ts` comes after the flags')
    assert.include(answer.hint, 'test:tui takes no names')
    assert.include(answer.hint, 'pnpm test:unit apps/tui/test/example.test.ts')
    assert.include(answer.hint, 'pnpm test:unit <file>')
  })

  it('does not refuse an option given twice; Vitest reports it', () => {
    assert.deepStrictEqual(plan('tui', '--maxWorkers', '2', '--maxWorkers', '3'), {
      _tag: 'Run',
      filters: ['/repo/apps/tui/'],
      flags: ['--maxWorkers', '2', '--maxWorkers', '3'],
    })
  })

  it('runs plugin names before the flags, with Vitest consuming the flag values', () => {
    assert.deepStrictEqual(plan('plugins', 'threads', 'backlog', '--coverage'), {
      _tag: 'Run',
      filters: ['/repo/plugins/threads/', '/repo/plugins/backlog/'],
      flags: ['--coverage'],
    })
    assert.deepStrictEqual(plan('plugins', 'threads', '-t', 'some name'), {
      _tag: 'Run',
      filters: ['/repo/plugins/threads/'],
      flags: ['-t', 'some name'],
    })
  })

  it('refuses file names after a scope that takes none, naming the command that runs them', () => {
    const answer = plan('web', 'apps/web/test/example.test.ts')
    assert.strictEqual(answer._tag, 'Usage')
    if (answer._tag !== 'Usage') return
    assert.include(answer.message, 'test:web takes no names')
    assert.include(answer.message, 'apps/web/test/example.test.ts')
    assert.include(answer.hint, 'pnpm test:unit apps/web/test/example.test.ts')
    assert.include(answer.hint, 'pnpm test:unit <file>')
  })

  it('answers help, and refuses a missing or mistyped scope', () => {
    assert.deepStrictEqual(plan('--help'), { _tag: 'Help' })
    assert.strictEqual(plan()._tag, 'Usage')
    const mistyped = plan('webb')
    assert.strictEqual(mistyped._tag, 'Usage')
    if (mistyped._tag === 'Usage') assert.include(mistyped.message, 'Did you mean web?')
  })

  const fleetPlan = (fleet: boolean, ci: boolean, ...args: ReadonlyArray<string>) => scopePlan({ root: '/repo', args, plugins, fleet, ci, filtersAfterFlags })

  it('refuses every whole scope on a machine with a fleet, naming the fleet command and the opt-in', () => {
    for (const scope of scopeNames) {
      const answer = fleetPlan(true, false, scope)
      assert.strictEqual(answer._tag, 'Usage', scope)
      if (answer._tag !== 'Usage') continue
      assert.include(answer.message, 'node --run test:remote -- unit --changed')
      assert.include(answer.message, 'NOTRECODE_TEST_REMOTE_ALLOW_LOCAL=1')
    }
  })

  it('runs named plugins on a machine with a fleet', () => {
    assert.deepStrictEqual(fleetPlan(true, false, 'plugins', 'threads', 'backlog'), {
      _tag: 'Run',
      filters: ['/repo/plugins/threads/', '/repo/plugins/backlog/'],
      flags: [],
    })
  })

  it('runs a whole scope when no fleet is configured', () => {
    assert.deepStrictEqual(fleetPlan(false, false, 'web'), { _tag: 'Run', filters: ['/repo/apps/web/'], flags: [] })
  })

  it('runs a whole scope in CI', () => {
    assert.deepStrictEqual(fleetPlan(true, true, 'plugins'), { _tag: 'Run', filters: ['/repo/plugins/'], flags: [] })
  })

  it('accepts a plugins/ path, with or without a trailing slash, as the plugin name', () => {
    for (const name of ['plugins/threads', 'plugins/threads/']) {
      assert.deepStrictEqual(plan('plugins', name), {
        _tag: 'Run',
        filters: ['/repo/plugins/threads/'],
        flags: [],
      })
    }
  })
})
