import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CliConfig, CliOutput, Command, CommandSpec, GlobalFlag } from 'effect/cli'
import { Effect, Layer, Option, Ref, Schema, Stdio, Terminal } from 'effect'
import { cliTree } from '../src/cli.ts'
import type { Generated } from '../src/exposed/commands.ts'
import type { ExposedOperation } from '../src/exposed/manifest.ts'
import { exposedPlan } from '../src/exposed/plan.ts'
import { bufferedOutput } from '../src/output.ts'

const empty: Schema.Json = { type: 'object', properties: {} }
const exposed = (operation: string, extra: Partial<ExposedOperation> = {}): ExposedOperation => ({
  operation,
  kind: 'query',
  description: `${operation} does it.`,
  readOnly: true,
  destructive: false,
  inputSchema: empty,
  ...extra,
})

const generated: Generated = {
  commands: exposedPlan.commands({
    operations: [
      exposed('threads.tail'),
      exposed('notes.add'),
      exposed('notes.list'),
      // An alias whose first word names no other command: a group only the alias leads to.
      exposed('notes.find', { cli: { aliases: [['tasks', 'find']] } }),
      exposed('backlog.list'),
      exposed('acme.x', { origin: { plugin: 'acme', kind: 'hot' } }),
    ],
  }),
}

const terminal = Layer.succeed(
  Terminal.Terminal,
  Terminal.make({
    columns: Effect.succeed(80),
    rows: Effect.succeed(24),
    size: Effect.die('not a terminal'),
    readInput: Effect.die('not a terminal'),
    readLine: Effect.die('not a terminal'),
    display: () => Effect.void,
  }),
)

/** What `runCli` prints for `args` with this tree: help, version, or the parse failure's tag (no handler runs). */
const printed = (tree: ReturnType<typeof cliTree.make>, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const lines = yield* Ref.make<ReadonlyArray<string>>([])
    const formatter = CliOutput.defaultFormatter({ colors: false })
    // `presenterFor` in cli.ts, writing to a list.
    const presenter = CliOutput.layerPresenter({
      present: event =>
        Ref.update(lines, all => [
          ...all,
          event._tag === 'Help' ? formatter.formatHelpDoc(event.helpDoc) : event._tag === 'Version' ? event.version : event._tag,
        ]),
    })
    const exit = yield* Effect.exit(
      Command.runWith(tree, { version: 'test' })(args).pipe(
        Effect.provide(Layer.mergeAll(presenter, CliOutput.layer(formatter), CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }))),
        Effect.provideService(CliOutput.Formatter, formatter),
      ),
    )

    return { lines: yield* Ref.get(lines), failure: exit._tag === 'Failure' ? String(exit.cause) : undefined }
  }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, Stdio.layerTest({ stdinIsTerminal: Effect.succeed(false) }), terminal)),
    Effect.provide(Effect.map(bufferedOutput, buffered => buffered.layer).pipe(Layer.unwrap)),
  )

/** Every command path in the whole tree, from the root down. */
const pathsOf = (tree: ReturnType<typeof cliTree.make>): ReadonlyArray<ReadonlyArray<string>> => {
  const walk = (path: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> => {
    const spec = Option.getOrUndefined(CommandSpec.resolve(tree, ['notre', ...path]))
    if (spec === undefined) return []
    return [path, ...spec.subcommands.flatMap(sub => walk([...path, sub.name]))]
  }
  return walk([])
}

describe('only the top-level command an argv names is built', () => {
  it('rootWord: a known hand-written or generated first word; prompts, flags with values and completion get the whole tree', () => {
    const word = (args: ReadonlyArray<string>) => cliTree.rootWord(args, generated)
    assert.strictEqual(word(['threads', 'list']), 'threads')
    assert.strictEqual(word(['--json', 'threads']), 'threads')
    assert.strictEqual(word(['op', 'run']), 'ops')
    assert.strictEqual(word(['backlog']), 'backlog')
    assert.strictEqual(word(['tasks', 'find']), 'tasks')
    assert.strictEqual(word(['acme', 'x']), 'acme')
    for (const args of [['hello there', '--help'], ['--model', 'x', 'threads'], ['-p', 'hi'], [], ['__complete', '--', 'th'], ['fix']]) {
      assert.isUndefined(word(args), JSON.stringify(args))
    }
  })

  it('each hand-written name builds exactly that command', () => {
    const names = Option.getOrThrow(CommandSpec.resolve(cliTree.handWritten(), ['notre'])).subcommands.map(sub => sub.name)
    for (const name of names) {
      const only = Option.getOrThrow(CommandSpec.resolve(cliTree.make(generated, name), ['notre'])).subcommands.map(sub => sub.name)
      assert.deepStrictEqual(only, [name])
    }
  })

  it.effect(
    'help, version and parse failures are the same with the subtree as with the whole tree, for every path and for a prompt',
    () =>
      Effect.gen(function* () {
        const whole = cliTree.make(generated)
        const samples = [
          ...pathsOf(whole).map(path => [...path, '--help']),
          ['hello there', '--help'],
          ['--json', 'threads', '--help'],
          ['op', '--help'],
          ['threads', 'bogus'],
          ['--version'],
        ]
        for (const args of samples) {
          const subtree = cliTree.make(generated, cliTree.rootWord(args, generated))
          const expected = yield* printed(whole, args)
          assert.deepStrictEqual(yield* printed(subtree, args), expected, `notre ${args.join(' ')}`)
          if (args.includes('--help')) assert.match(expected.lines[0] ?? '', /USAGE/u, `notre ${args.join(' ')} prints help`)
        }
        assert.isAbove(samples.length, 100)
        // The prompt's help lists every command: a subtree there would have lost them.
        const prompt = yield* printed(whole, ['hello there', '--help'])
        assert.include(prompt.lines.join('\n'), 'threads')
        assert.include(prompt.lines.join('\n'), 'backlog')
      }),
    // Renders the help of every path in the hand-written tree twice (a few hundred renders).
    30_000,
  )
})
