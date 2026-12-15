import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, Layer, Path, Schema } from 'effect'
import { instructionsBuiltin } from '../src/builtin.ts'
import { nativeHarnessOf, nativeRulesFile, type NativeHarness } from '../src/native-rules.ts'
import { instructions, platform, tree } from './fixtures.ts'

/**
 * A native turn reads both our own global rules (`~/.agents`, the shared folder other harnesses already use) and the
 * global rules file of the harness whose model it runs on (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`,
 * `~/.config/opencode/AGENTS.md`). The native file comes first: it is the outermost thing the model was told.
 */
describe('native harness global rules', () => {
  it.effect('a Claude turn loads CLAUDE.md, then the global roots, then the project', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/.claude/CLAUDE.md': 'claude',
        'home/.codex/AGENTS.md': 'codex',
        'home/.config/opencode/AGENTS.md': 'opencode',
        'home/Library/Application Support/notrecode/AGENTS.md': 'os',
        'home/.agents/AGENTS.md': 'agents',
        'repo/.jj/repo': '',
        'repo/AGENTS.md': 'project',
      })
      const service = yield* instructions({ home: `${root}/home`, platform: 'darwin' })
      const resolved = yield* service.resolve({ cwd: `${root}/repo`, model: 'anthropic/claude-opus-5-5' })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['claude', 'os', 'agents', 'project'],
      )
      assert.deepStrictEqual(resolved.documents[0]?.reason, {
        _tag: 'NativeGlobal',
        harness: 'claude',
        model: 'anthropic/claude-opus-5-5',
      })
    }).pipe(Effect.provide(platform)),
  )

  it.effect('the model picks the harness file, whichever route serves it', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/.claude/CLAUDE.md': 'claude',
        'home/.codex/AGENTS.md': 'codex',
        'home/.config/opencode/AGENTS.md': 'opencode',
        'home/Library/Application Support/notrecode/AGENTS.md': 'os',
        'home/.agents/AGENTS.md': 'agents',
        'repo/.jj/repo': '',
        'repo/AGENTS.md': 'project',
      })
      const service = yield* instructions({ home: `${root}/home`, platform: 'darwin' })
      const first = (model: string) =>
        Effect.map(service.resolve({ cwd: `${root}/repo`, model }), resolved => resolved.documents.map(document => document.content)[0])

      assert.strictEqual(yield* first('anthropic/claude-opus-5-5'), 'claude')
      assert.strictEqual(yield* first('openrouter/anthropic/claude-sonnet-4'), 'claude')
      assert.strictEqual(yield* first('openai/gpt-5.5'), 'codex')
      assert.strictEqual(yield* first('opencode-go/deepseek-v4.1-flash'), 'opencode')
      for (const model of ['deepseek/deepseek-chat', undefined]) {
        const resolved = yield* service.resolve(model === undefined ? { cwd: `${root}/repo` } : { cwd: `${root}/repo`, model })
        assert.deepStrictEqual(
          resolved.documents.map(document => document.content),
          ['os', 'agents', 'project'],
          `no native harness file for ${model ?? 'an unknown model'}`,
        )
      }
    }).pipe(Effect.provide(platform)),
  )

  it.effect('nativeRules: false turns the harness file off, keeping the global roots', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/.claude/CLAUDE.md': 'claude',
        'home/.agents/AGENTS.md': 'agents',
        'repo/.jj/repo': '',
        'repo/AGENTS.md': 'project',
      })
      const service = yield* instructions({ home: `${root}/home`, platform: 'darwin', nativeRules: false })
      const resolved = yield* service.resolve({ cwd: `${root}/repo`, model: 'anthropic/claude-opus-5-5' })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['agents', 'project'],
      )
    }).pipe(Effect.provide(platform)),
  )

  it.effect('globalRules: false turns the shared file off, keeping the OS root', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/Library/Application Support/notrecode/AGENTS.md': 'os',
        'home/.agents/AGENTS.md': 'agents',
        'repo/.jj/repo': '',
        'repo/AGENTS.md': 'project',
      })
      const service = yield* instructions({ home: `${root}/home`, platform: 'darwin', globalRules: false })
      const resolved = yield* service.resolve({ cwd: `${root}/repo` })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['os', 'project'],
      )
    }).pipe(Effect.provide(platform)),
  )

  it.effect('globalRules moves the shared file, replacing the agents folder', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/Library/Application Support/notrecode/AGENTS.md': 'os',
        'home/.agents/AGENTS.md': 'agents',
        'elsewhere/RULES.md': 'elsewhere',
        'repo/.jj/repo': '',
        'repo/AGENTS.md': 'project',
      })
      const service = yield* instructions({
        home: `${root}/home`,
        platform: 'darwin',
        globalRules: `${root}/elsewhere/RULES.md`,
      })
      const resolved = yield* service.resolve({ cwd: `${root}/repo` })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['os', 'elsewhere', 'project'],
      )
    }).pipe(Effect.provide(platform)),
  )

  it.effect('the default global rules file is the shared agents file', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/Library/Application Support/notrecode/AGENTS.md': 'os',
        'home/.agents/AGENTS.md': 'agents',
        'repo/.jj/repo': '',
        'repo/AGENTS.md': 'project',
      })
      const service = yield* instructions({ home: `${root}/home`, platform: 'darwin' })
      const resolved = yield* service.resolve({ cwd: `${root}/repo` })
      assert.deepStrictEqual(
        resolved.documents.map(document => document.content),
        ['os', 'agents', 'project'],
      )
    }).pipe(Effect.provide(platform)),
  )

  it('the built-in config accepts a rules path or false, not another value', () => {
    const decode = Schema.decodeUnknownSync(instructionsBuiltin.config)
    assert.throws(() => decode({ globalRules: 1 }))
  })

  it.effect('the harness home comes from the environment when the plugin names no home', () =>
    Effect.gen(function* () {
      const root = yield* tree({
        'home/.agents/AGENTS.md': 'agents',
        'profile/CLAUDE.md': 'profile',
        'repo/.jj/repo': '',
      })
      const environment = Layer.mergeAll(
        platform,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: `${root}/home`, CLAUDE_CONFIG_DIR: `${root}/profile` } })),
      )
      yield* Effect.gen(function* () {
        const service = yield* instructions({ home: undefined, platform: 'darwin' })
        const resolved = yield* service.resolve({ cwd: `${root}/repo`, model: 'anthropic/claude-opus-5-5' })
        assert.deepStrictEqual(
          resolved.documents.map(document => document.content),
          ['profile', 'agents'],
        )
      }).pipe(Effect.provide(environment))
    }).pipe(Effect.provide(platform)),
  )
})

describe('nativeHarnessOf', () => {
  it('maps catalog model ids to the harness whose global rules file they read', () => {
    const rows: ReadonlyArray<readonly [string, NativeHarness | undefined]> = [
      ['anthropic/claude-opus-5-5', 'claude'],
      ['anthropic/claude-sonnet-4-5', 'claude'],
      ['openrouter/anthropic/claude-sonnet-4', 'claude'],
      ['openai/gpt-5.5', 'codex'],
      ['openai/gpt-5.3-codex', 'codex'],
      ['openai/o3', 'codex'],
      ['openai/gpt-6.2-sol', 'codex'],
      ['opencode-go/deepseek-v4.1-flash', 'opencode'],
      ['opencode/glm-5', 'opencode'],
      ['openrouter/anthropic/claude-sonnet-4-6', 'claude'],
      ['deepseek/deepseek-flash', undefined],
      ['deepseek/deepseek-v4-pro', undefined],
      ['mistral/mistral-large', undefined],
    ]
    for (const [model, harness] of rows) assert.strictEqual(nativeHarnessOf(model), harness, model)
  })

  it.effect('joins the one rules file each harness documents, skipping a home no environment names', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const homes = { claude: '/a/.claude', codex: '/a/.codex', opencodeConfig: '/a/.config/opencode' }
      assert.strictEqual(nativeRulesFile('claude', homes, path), '/a/.claude/CLAUDE.md')
      assert.strictEqual(nativeRulesFile('codex', homes, path), '/a/.codex/AGENTS.md')
      assert.strictEqual(nativeRulesFile('opencode', homes, path), '/a/.config/opencode/AGENTS.md')
      assert.isUndefined(nativeRulesFile('claude', { codex: '/a/.codex' }, path))
    }).pipe(Effect.provide(platform)),
  )
})
