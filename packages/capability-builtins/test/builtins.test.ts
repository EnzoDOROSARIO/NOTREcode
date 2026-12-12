import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Schema } from 'effect'
import { capabilityBuiltins } from '../src/builtins.ts'
import { capabilities, type Capability } from '../src/capabilities.ts'

/**
 * The one declaration of the capability built-ins both profiles compose (`apps/cli/src/profile.ts`, the dev web app's
 * `apps/web/src/server/profile.ts`). Pinning it here fails when an entry gains a capability id nobody can turn on, when a
 * capability has no entry, or when an entry needing a project loads without one.
 */

const entriesOf = (options: { readonly project?: string | null; readonly enabled: ReadonlyArray<Capability> }) =>
  capabilityBuiltins({
    project: options.project === undefined ? '/p/notrecode' : options.project,
    platform: NodeServices.layer,
    enabled: new Set(options.enabled),
    scriptedTurns: undefined,
  })

/** Every entry, in the order a profile composes them: `config` stays out on purpose (each profile adds it last). */
const declarationOrder = [
  'models',
  'tools',
  'instructions',
  'memory',
  'workspace',
  'checkpoints',
  'processes',
  'processes-supervisor',
  'terminal',
  'code-intel',
  'agent-loop',
  'codemode',
  'watchtower',
  'sessions',
  'ai-accounts',
  'agent-runtimes',
]

/** Entries a profile never turns on by capability: codemode spends a process, agent-runtimes a subscription. */
const optIn = new Set(['codemode', 'agent-runtimes'])

/** Entries that read or write the project's tree: without a project they stay off, whatever a config says. */
// `workspace` stays on without a project: each thread's workspace then comes from its own folder.
const needingProject = new Set(['tools', 'instructions', 'checkpoints', 'code-intel'])

describe('the shared capability built-ins', () => {
  it('declares every capability id exactly once, in the documented order, each with a description and a config schema', () => {
    const builtins = entriesOf({ enabled: [] })
    assert.deepStrictEqual(
      builtins.map(builtin => builtin.id),
      declarationOrder,
    )
    for (const builtin of builtins) {
      assert.isNotEmpty(builtin.description, `${builtin.id} says what it is for`)
      assert.isNotNull(builtin.configSchema, `${builtin.id} has a config Schema, which the settings registry reads`)
    }
    for (const capability of capabilities) if (capability !== 'config') assert.include(declarationOrder, capability, `${capability} has an entry`)
  })

  it('turns on exactly the capabilities the profile names, and keeps every other entry declared and off', () => {
    const enabled = entriesOf({ enabled: capabilities })
    for (const builtin of enabled) assert.isTrue(builtin.enabledByDefault || optIn.has(builtin.id), `${builtin.id} is on when its capability is`)
    assert.isTrue(
      enabled.filter(builtin => builtin.id === 'codemode' || builtin.id === 'agent-runtimes').every(builtin => !builtin.enabledByDefault),
      'codemode and agent-runtimes stay off until a plugin entry or setup turns them on',
    )
    const none = entriesOf({ enabled: [] })
    assert.deepStrictEqual(
      none.filter(builtin => builtin.enabledByDefault).map(builtin => builtin.id),
      [],
      'an empty enabled set turns nothing on',
    )
  })

  /**
   * A Vibe account signs in to its subscription and a turn has to bill the same allowance: with no `auth` in the config
   * the runtime must force the OIDC login, and only an explicit `cli` keeps the CLI's own environment (an ambient API
   * key then spends API credit).
   */
  it('defaults the Vibe runtime to the subscription OIDC login and keeps an explicit cli', () => {
    const entry = entriesOf({ enabled: [] }).find(item => item.id === 'agent-runtimes')
    assert.isDefined(entry)
    if (entry?.configSchema === undefined) return
    const decode = Schema.decodeUnknownSync(entry.configSchema)
    assert.deepStrictEqual(
      decode({}),
      { auth: 'oidc', mcpGateway: true, globalInstructions: true, claudeSessions: false },
      'no auth setting bills the subscription',
    )
    assert.deepStrictEqual(
      decode({ auth: 'cli' }),
      { auth: 'cli', mcpGateway: true, globalInstructions: true, claudeSessions: false },
      'an explicit cli stays explicit',
    )
    assert.deepStrictEqual(
      decode({ auth: 'oidc', mcpGateway: false }),
      { auth: 'oidc', mcpGateway: false, globalInstructions: true, claudeSessions: false },
      'the MCP gateway turns off',
    )
    assert.deepStrictEqual(
      decode({ globalInstructions: false, claudeSessions: false }),
      { auth: 'oidc', mcpGateway: true, globalInstructions: false, claudeSessions: false },
      "a person's global instructions can be left out",
    )
  })

  it.live('loads every supported external runtime when enabled', () =>
    Effect.gen(function* () {
      const entry = entriesOf({ enabled: [] }).find(item => item.id === 'agent-runtimes')
      assert.isDefined(entry)
      if (entry === undefined) return
      const plugins = yield* entry.resolve({})
      assert.deepStrictEqual(
        plugins.map(plugin => plugin.id).sort(),
        ['claude-code', 'codex', 'commandcode', 'copilot', 'keeper', 'opencode', 'pi', 'vibe'].map(id => `agent-runtimes-${id}`).sort(),
      )
    }),
  )

  /**
   * A server started without a project still keeps thread workspaces: each thread names its own folder, and the
   * Workspaces panel the page offers reads `workspaces.list`, which only the full plugin serves.
   */
  it.live('serves the thread workspaces without a project, with no automatic workspace', () =>
    Effect.gen(function* () {
      const entry = entriesOf({ project: null, enabled: capabilities }).find(item => item.id === 'workspace')
      assert.isDefined(entry)
      if (entry === undefined) return
      const plugins = yield* entry.resolve({})
      const operations = plugins.flatMap(plugin => (plugin.operations ?? []).map(operation => operation.id))
      assert.includeMembers(operations, ['workspaces.list', 'workspaces.integrate', 'workspaces.remove', 'vcs.log'])
    }),
  )

  it('keeps the entries that read the project off when the profile has none (the dev app without --project)', () => {
    const enabled = entriesOf({ project: null, enabled: capabilities })
    for (const builtin of enabled)
      assert.strictEqual(builtin.enabledByDefault, !needingProject.has(builtin.id) && !optIn.has(builtin.id), `${builtin.id} with no project`)
  })
})
