import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, type Scope } from 'effect'
import { mistypedCommand } from '../src/obvious-command.ts'
import { recordOutput, runMainIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const paths = [['serve'], ['server'], ['setup'], ['threads'], ['threads', 'list'], ['threads', 'create']] as const

describe('a mistyped command', () => {
  it('is the word closest to a command path, at any depth', () => {
    assert.deepInclude(mistypedCommand({ words: ['seerve'], paths }), { word: 'seerve', suggestion: 'serve' })
    assert.deepInclude(mistypedCommand({ words: ['threds', 'list'], paths }), { word: 'threds', suggestion: 'threads' })
    assert.deepInclude(mistypedCommand({ words: ['threads', 'lst'], paths }), { word: 'lst', suggestion: 'threads list' })
  })

  it('is not a known command, a quoted prompt, or an operation id after a verb', () => {
    assert.isUndefined(mistypedCommand({ words: ['threads', 'list'], paths }))
    // A two-letter word may be a generated alias (`ps`) the hand-written table cannot know.
    assert.isUndefined(mistypedCommand({ words: ['ps'], paths: [['ops']] }))
    // A quoted sentence is one positional with spaces: a prompt, never a command.
    assert.isUndefined(mistypedCommand({ words: ['fix the test'], paths }))
    // `threads.list` is a positional after `ops run`: nothing is a command word below that path.
    assert.isUndefined(mistypedCommand({ words: ['ops', 'run', 'threads.list'], paths }))
  })

  it('suggests a unique prefix, and falls back to edit distance when a prefix is shared', () => {
    assert.deepInclude(mistypedCommand({ words: ['serv'], paths: [['serve'], ['server'], ['setup']] }), { suggestion: 'serve' })
    assert.deepInclude(mistypedCommand({ words: ['setu'], paths: [['serve'], ['server'], ['setup']] }), { suggestion: 'setup' })
    assert.deepInclude(mistypedCommand({ words: ['threads', 'lst'], paths: [['threads'], ['threads', 'list'], ['threads', 'create']] }), {
      suggestion: 'threads list',
    })
    assert.isUndefined(mistypedCommand({ words: ['zzz'], paths: [['list']] }))
  })
})

describe('mao refuses an obvious command typo before booting', () => {
  live(
    'prints the suggestion and exits 2, writing neither a thread nor anything into the home',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const before = yield* fs.readDirectory(dirs.home)
        const result = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['seerve'], terminal: true })
        assert.strictEqual(result.exitCode, 2)
        assert.include(result.stderr, 'unknown command "seerve"')
        assert.include(result.stderr, 'Did you mean mao serve?')
        assert.include(result.stderr, 'mao -- seerve')
        // Booted no runtime: no manifest cache, SQLite, plugin directory or thread was written.
        assert.deepStrictEqual(yield* fs.readDirectory(dirs.home), before)
        yield* recordOutput({ name: 'unknown-command', command: 'mao seerve', text: result.output, replace: [] })
      }),
    10_000,
  )

  live(
    'refuses a mistyped group subcommand the same way',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['threds', 'list'], terminal: true })
        assert.strictEqual(result.exitCode, 2)
        assert.include(result.stderr, 'unknown command "threds"')
        assert.include(result.stderr, 'Did you mean mao threads?')
      }),
    10_000,
  )
})
