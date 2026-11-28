import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { aliasTableOf, commandAliases } from '../src/command-aliases.ts'
import { builtinOperations } from '../src/exposed/builtin-operations.gen.ts'
import type { ExposedOperation } from '../src/exposed/manifest.ts'
import { exposedPlan } from '../src/exposed/plan.ts'
import { runCliIn, scratch, type Scratch } from './harness.ts'

/**
 * jj-style shorthands: `mao t l` is `mao threads list`. Every alias is declared beside its command (the table for a
 * hand-written one, the manifest row for a plugin's, the group's own declaration for a generated command's verb) and the
 * table refuses a contradiction instead of picking a winner, so adding a sibling can never repoint an existing letter.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

// A first call in a fresh home boots the runtime to build the exposed manifest: 5-6 s on an idle M4, more under load.
const bootsRuntime = 60_000

const exposed = (operation: string): ExposedOperation => ({
  operation,
  kind: 'query',
  description: `${operation} does one thing. It reads only.`,
  readOnly: true,
  destructive: false,
  inputSchema: { type: 'object', properties: {} },
})

const mao = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

const complete = (dirs: Scratch, words: ReadonlyArray<string>) =>
  Effect.map(mao(dirs, ['__complete', '--', ...words]), result => result.stdout.split('\n').filter(line => line.length > 0))

describe('one alias table, built from declarations', () => {
  it('a letter two words at one level claim fails the build', () => {
    assert.throws(
      () =>
        aliasTableOf({
          paths: [['threads'], ['triggers']],
          declared: [
            { path: 'threads', alias: 't' },
            { path: 'triggers', alias: 't' },
          ],
          derived: [],
        }),
      /mao t would mean both mao (threads|triggers) and mao (threads|triggers)/u,
    )
  })

  it('a letter that spells a sibling command fails the build', () => {
    assert.throws(
      () => aliasTableOf({ paths: [['threads'], ['threads', 'l']], declared: [{ path: 'threads list', alias: 'l' }], derived: [] }),
      /a command of its own/u,
    )
  })

  it('a generated verb that would take a declared letter fails the build, so no letter silently changes meaning', () => {
    assert.throws(
      () =>
        aliasTableOf({
          paths: [['threads'], ['threads', 'list'], ['threads', 'show']],
          declared: [{ path: 'threads show', alias: 'l' }],
          derived: [{ path: 'threads list', alias: 'l' }],
        }),
      /would mean both/u,
    )
  })

  it('a generated verb takes its own first letter, and loses it when a sibling shares it', () => {
    const alone = exposedPlan.commands({ operations: [exposed('threads.list')] })
    assert.strictEqual(alone[0]?.alias, 'l')
    // `list` and `lint` both start with `l`: neither gets the letter, and the plan says so instead of picking one.
    const shared = [exposed('threads.list'), exposed('threads.lint')]
    assert.deepStrictEqual(
      exposedPlan.commands({ operations: shared }).map(command => command.alias),
      [undefined, undefined],
    )
    const withheld = exposedPlan.withheld({ operations: shared })
    assert.deepStrictEqual(
      withheld.map(each => [each.path, each.alias]),
      [
        ['threads list', 'l'],
        ['threads lint', 'l'],
      ],
    )
    assert.include(withheld[0]?.reason ?? '', 'first letter "l"')
  })

  it('the shipped table has no conflict: threads list is t l, and an argument is never expanded', () => {
    const commands = exposedPlan.commands({ operations: builtinOperations })
    const table = commandAliases.table({ generated: { commands } })
    for (const alias of commandAliases.declared) assert.match(alias.alias, /^[a-z]$/u)
    assert.strictEqual(table.of('threads'), 't')
    assert.strictEqual(table.of('threads list'), 'l')
    assert.strictEqual(table.shorthand('threads list'), 't l')
    assert.strictEqual(table.shorthand('threads remote list'), undefined)
    assert.deepStrictEqual(table.expand(['t', 'l']), ['threads', 'list'])
    assert.deepStrictEqual(table.expand(['t', 'l', '--limit', '3']), ['threads', 'list', '--limit', '3'])
    // A word that is no command word at its position ends the walk: it is that command's own argument.
    assert.deepStrictEqual(table.expand(['tool', 'threads.list']), ['tool', 'threads.list'])
  })
})

describe('the shorthand a person types', () => {
  live(
    'mao t --help is mao threads --help, and shows the letter',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const aliased = yield* mao(dirs, ['t', '--help'])
        const spelled = yield* mao(dirs, ['threads', '--help'])
        assert.isTrue(aliased.success, aliased.output)
        assert.strictEqual(aliased.stdout, spelled.stdout)
        assert.include(aliased.stdout, 'list, l')
        assert.include(aliased.stdout, 'show, s')
        assert.notInclude(aliased.stderr, 'not loaded', 'an alias boots nothing')
      }),
    bootsRuntime,
  )

  live(
    'mao --help names each group’s letter beside its name',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const help = yield* mao(dirs, ['--help'])
        assert.isTrue(help.success, help.output)
        assert.include(help.stdout, 'threads (t)')
        assert.include(help.stdout, 'plugins (p)')
        assert.include(help.stdout, 'mao t l')
      }),
    bootsRuntime,
  )

  live(
    'completion offers the letters beside the words they abbreviate',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const top = yield* complete(dirs, [''])
        assert.include(top, 'threads')
        assert.include(top, 't')
        const threads = yield* complete(dirs, ['threads', ''])
        assert.include(threads, 'list')
        assert.include(threads, 'l')
      }),
    bootsRuntime,
  )

  live(
    'mao t l runs mao threads list',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const created = yield* mao(dirs, ['threads', 'new', 'aliased thread', '--json'])
        assert.isTrue(created.success, created.output)
        const listed = yield* mao(dirs, ['t', 'l', '--json'])
        assert.isTrue(listed.success, listed.output)
        assert.include(listed.stdout, 'aliased thread')
        const spelled = yield* mao(dirs, ['threads', 'list', '--json'])
        assert.strictEqual(listed.stdout, spelled.stdout)
        // A declared row's letter too: `mao t n` creates a thread, `mao t s` shows it.
        const another = yield* mao(dirs, ['t', 'n', 'second', '--json'])
        assert.isTrue(another.success, another.output)
        assert.include(another.stdout, 'second')
      }),
    bootsRuntime,
  )
})
