import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import type { CommandEntry } from '../src/command-table.ts'
import { exposedPlan } from '../src/exposed/plan.ts'
import type { ExposedOperation } from '../src/exposed/manifest.ts'
import { helpTiers, renderEveryday, tiersOf } from '../src/help-tiers.ts'
import { recordOutput, runCliIn, scratch, type Scratch } from './harness.ts'

/**
 * The tiered `mao --help` (QA 2026-11-28): a hand-written tree plus 321 generated commands listed on one page is not a
 * help screen, it is an inventory. `mao --help` prints the everyday commands, then names the groups; `mao help <group>`
 * and `mao --help --all` reach the rest without a person scrolling 136 lines they did not ask for.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout = 60_000) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const mao = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

/** The names listed under one help heading, in printed order (`EVERYDAY`, `GROUPS`, `SUBCOMMANDS`). */
const section = (help: string, heading: string): ReadonlyArray<string> => {
  const lines = help.split('\n')
  const start = lines.findIndex(line => line.trim() === heading)
  if (start === -1) return []
  const names: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') continue
    const name = /^ {2}([a-z0-9][a-z0-9-]*)/u.exec(line)?.[1]
    if (name === undefined) break
    names.push(name)
  }
  return names
}

/** `EVERYDAY` is one entry per line with a summary; `GROUPS` wraps names, so every line starts with a name too. */
const everyday = (help: string) => section(help, 'EVERYDAY')

const exposed = (operation: string, extra: Partial<ExposedOperation> = {}): ExposedOperation => ({
  operation,
  kind: 'query',
  description: `${operation} does one thing. It reads only.`,
  readOnly: true,
  destructive: false,
  inputSchema: { type: 'object', properties: {} },
  ...extra,
})

const entry = (path: string, extra: Partial<CommandEntry> = {}): CommandEntry => ({
  path,
  summary: `${path} summary.`,
  target: { kind: 'local', action: path },
  json: 'Json',
  ...extra,
})

describe('the tier a command belongs to is declared where the command is declared', () => {
  it('an exposure marked `cli.featured` puts its group in the everyday list, not a list in core', () => {
    const tiers = tiersOf({
      entries: [entry('setup', { featured: true }), entry('threads list')],
      groups: { threads: 'Threads and their messages.' },
      everydayGroups: [],
      generated: { commands: exposedPlan.commands({ operations: [exposed('accounts.list', { cli: { featured: true } })] }) },
    })
    assert.deepStrictEqual(
      tiers.everyday.map(each => each.name),
      ['accounts', 'setup'],
    )
    // `accounts.list` is featured; the everyday line names the group a person types, not the leaf.
    assert.include(tiers.everyday[0]?.summary, 'accounts.list does one thing.')
    // Nothing featured it, so `threads` is a group only.
    assert.deepStrictEqual(tiers.groups, ['threads'])
  })

  it('a plugin manifest command row marked `featured` puts its own path in the everyday list', () => {
    const tiers = tiersOf({
      entries: [entry('config get', { featured: true, plugin: 'config' }), entry('skills show')],
      groups: { skills: 'Skills: SKILL.md folders.' },
      everydayGroups: [],
      generated: { commands: [] },
    })
    assert.deepStrictEqual(
      tiers.everyday.map(each => each.name),
      ['config'],
    )
    assert.deepStrictEqual(tiers.groups, ['skills'])
  })

  it('nothing featured leaves every served group in the GROUPS block, sorted, with no duplicates, and no dead word', () => {
    const tiers = tiersOf({
      entries: [entry('status'), entry('ops'), entry('threads list')],
      // `runs` is a summary with no command behind it (`traces` while its plugin is off): the help does not name it.
      groups: { threads: 'Threads and their messages.', runs: 'Durable runs.' },
      everydayGroups: [],
      generated: { commands: exposedPlan.commands({ operations: [exposed('accounts.list'), exposed('threads.tail')] }) },
    })
    assert.deepStrictEqual(tiers.everyday, [])
    assert.deepStrictEqual(tiers.groups, ['accounts', 'ops', 'status', 'threads'])
  })

  it('a declared group summary names no word when no command answers to it', () => {
    const tiers = tiersOf({
      entries: [entry('threads list')],
      groups: { threads: 'Threads and their messages.', traces: 'Traces the tracing plugin kept locally.', spaces: 'Spaces.' },
      everydayGroups: [],
      generated: { commands: [] },
    })
    assert.deepStrictEqual(tiers.groups, ['threads'])
  })

  it('renders the everyday list with summaries, then the groups, then how to reach the rest', () => {
    const text = renderEveryday({
      everyday: [
        { name: 'setup', summary: 'Guided setup: trust, a model account, a first thread.\nSecond line dropped.' },
        { name: 'threads', summary: 'Threads and their messages.' },
      ],
      groups: ['accounts', 'approve', 'budgets', 'doctor'],
    })
    assert.include(text, 'EVERYDAY')
    assert.include(text, 'setup')
    assert.include(text, 'Guided setup: trust, a model account, a first thread.')
    assert.notInclude(text, 'Second line dropped')
    assert.include(text, 'GROUPS')
    assert.include(text, 'accounts approve budgets doctor')
    // The two ways out of the tiered screen, spelled out: one group, or everything.
    assert.include(text, 'mao help <group>')
    assert.include(text, 'mao --help --all')
    assert.include(text, 'mao ops list --json')
  })

  it('recognizes the root help requests it owns and leaves every other argv to the parser', () => {
    assert.deepStrictEqual(helpTiers.request(['--help']), { kind: 'everyday' })
    assert.deepStrictEqual(helpTiers.request(['-h']), { kind: 'everyday' })
    assert.deepStrictEqual(helpTiers.request(['--json', '--help']), { kind: 'everyday' })
    // `--all` asks for today's full tree, and a group's own help is the parser's.
    assert.strictEqual(helpTiers.request(['--help', '--all']), undefined)
    assert.strictEqual(helpTiers.request(['threads', '--help']), undefined)
    assert.strictEqual(helpTiers.request(['help', 'threads']), undefined)
    assert.strictEqual(helpTiers.request([]), undefined)
  })
})

describe('mao --help on a fresh home', () => {
  live('prints the everyday commands and the groups, not the whole inventory', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const help = yield* mao(dirs, ['--help'])
      assert.isTrue(help.success, help.output)
      // The twelve entry points the lead decision names, less `help` (a word, not a command) and plus `status`.
      assert.deepStrictEqual(everyday(help.stdout), [
        'accounts',
        'approve',
        'chat',
        'config',
        'doctor',
        'plugins',
        'repl',
        'serve',
        'setup',
        'status',
        'threads',
        'tui',
      ])
      // One line per command group can still be 100 lines: the names wrap instead, so the screen stays readable.
      assert.include(help.stdout, 'GROUPS')
      for (const group of ['budgets', 'harness', 'webmcp']) assert.include(help.stdout, group)
      assert.isBelow(help.stdout.split('\n').length, 40, 'the tiered screen is a screen, not an inventory')
      assert.include(help.stdout, 'mao help <group>')
      assert.include(help.stdout, 'mao --help --all')
      assert.include(help.stdout, 'mao ops list --json')
      yield* recordOutput({ name: 'help-tiers', command: 'mao --help', text: help.stdout, replace: [] })
    }),
  )

  live('mao help <group> lists that group, exactly as <group> --help does', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const helped = yield* mao(dirs, ['help', 'budgets'])
      const flagged = yield* mao(dirs, ['budgets', '--help'])
      assert.isTrue(helped.success, helped.output)
      assert.strictEqual(helped.stdout, flagged.stdout)
      assert.include(helped.stdout, 'USAGE')
      assert.include(helped.stdout, 'mao budgets')
      assert.include(helped.stdout, 'set')
      yield* recordOutput({ name: 'help-tiers-group', command: 'mao help budgets', text: helped.stdout, replace: [] })
    }),
  )

  live('mao --help --all lists every command, group and generated verb', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const all = yield* mao(dirs, ['--help', '--all'])
      assert.isTrue(all.success, all.output)
      assert.include(all.stdout, 'SUBCOMMANDS')
      assert.include(all.stdout, 'GENERATED (exposed operations)')
      // What the tiered screen leaves out and an agent still needs: the long tail is printed in full.
      assert.include(all.stdout, 'docklayout')
      assert.include(all.stdout, 'webmcp')
      assert.isAbove(all.stdout.split('\n').length, 100)
      assert.notInclude(all.stdout, 'EVERYDAY')
    }),
  )

  live('the help screens all stay boot-free, an alias included: the home is never written', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      // `t --help` is the aliased group: expansion is a lookup over declared data, so it must not boot either.
      for (const args of [['--help'], ['--help', '--all'], ['help', 'threads'], ['t', '--help']]) {
        const helped = yield* mao(dirs, args)
        assert.isTrue(helped.success, helped.output)
        assert.notInclude(helped.stderr, 'not loaded', `mao ${args.join(' ')} boots nothing`)
      }
    }),
  )
})

/** The words under the `GROUPS` heading: the block wraps, so one line can carry several names. */
const groupNames = (help: string): ReadonlyArray<string> => {
  const lines = help.split('\n')
  const start = lines.findIndex(line => line.trim().startsWith('GROUPS'))
  if (start === -1) return []
  const names: Array<string> = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') break
    names.push(
      ...line
        .trim()
        .split(/\s+/u)
        .map(word => word.replace(/\([a-z]\)$/u, ''))
        .filter(word => word !== ''),
    )
  }
  return names
}

/**
 * QA M4 (web #3): the root help named 99 group words, five of which no command answered — `traces`, `hooks`, `spaces`,
 * `discovery` and `layout`. Each is a declared group summary whose commands exist only while its plugin is loaded, so
 * every one of them was a dead end: `mao help traces` printed the root REPL help. A group summary describes a command
 * that exists; it is no evidence that one does.
 */
describe('mao --help names only the groups a command serves', () => {
  live('offers no group word no command answers, and keeps the ones that are served', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const help = yield* mao(dirs, ['--help'])
      assert.isTrue(help.success, help.output)
      const named = groupNames(help.stdout)
      for (const word of ['traces', 'hooks', 'spaces', 'discovery', 'layout']) {
        assert.isFalse(named.includes(word), `mao --help does not offer ${word}`)
      }
      for (const word of ['budgets', 'harness', 'runs', 'webmcp']) {
        assert.isTrue(named.includes(word), `mao --help still offers ${word}`)
      }
    }),
  )

  live(
    'enabling the plugin puts its group back, with the help it has',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const off = yield* mao(dirs, ['traces', 'list'])
        assert.isFalse(off.success, off.output)
        assert.include(off.failure?.hint ?? '', 'mao plugins enable tracing')
        const enabled = yield* mao(dirs, ['plugins', 'enable', 'tracing'])
        assert.isTrue(enabled.success, enabled.output)
        // One command rebuilds the table (the switch made it stale); the help then reads a table that serves the group.
        yield* mao(dirs, ['traces', 'list', '--json'])
        const helped = yield* mao(dirs, ['help', 'traces'])
        assert.isTrue(helped.success, helped.output)
        assert.include(helped.stdout, 'mao traces')
        yield* mao(dirs, ['plugins', 'disable', 'tracing'])
      }),
    120_000,
  )
})
