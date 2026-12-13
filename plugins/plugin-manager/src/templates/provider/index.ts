import { Effect, FileSystem, Path } from 'effect'

/**
 * `plugins.create --template provider`: the scaffold for a CLI this installation does not know yet. The plugin it writes
 * is a *provider adapter* — the same shape `@notrecode/agent-runtimes` ships five of — so a team with its own CLI extends
 * notrecode by adding a plugin instead of forking one: `src/protocol.ts` decodes the CLI's stream, `src/plugin.ts` hands
 * that adapter to `externalAgentPlugin`, and `test/<id>.test.ts` proves both before anything is installed.
 *
 * Nothing here is created unless someone asks for it: the account pickers name the command, `plugins.create` runs it.
 */

const title = (id: string) =>
  id
    .split('-')
    .map(word => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join(' ')

/**
 * Packages the provider scaffold imports beyond the generic ones: the contract suite its adapter is checked against, and
 * the runtime that drives it. `plugins.create` links them from the NOTREcode that created the plugin when it can find
 * them, so the scaffold's test runs where it was written.
 */
export const providerTemplatePackages = ['@notrecode/agent-runtime-contracts', '@notrecode/agent-runtimes'] as const

/** The operation a provider scaffold defines: the adapter it drives, answerable with `notre ops run <id>.protocol '{}'`. */
export const providerTemplateOperation = (id: string) => `${id}.protocol`

/**
 * The files of a provider plugin, relative to its directory. `src/protocol.ts` is this template's own adapter, copied
 * byte for byte: one file is the reference the conformance test proves and the one the scaffold ships, so the two can
 * never drift.
 */
export const providerTemplateFiles = (options: { readonly id: string; readonly description: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const id = options.id
    const description = options.description
    const adapterSource = yield* fs.readFileString(yield* path.fromFileUrl(new URL('./protocol.ts', import.meta.url)))

    return {
      'notrecode.plugin.json': `${JSON.stringify(
        {
          id,
          name: title(id),
          description,
          version: '0.1.0',
          entry: 'src/plugin.ts',
          requires: { plugins: ['agent-loop', 'runs', 'agent-runtimes'] },
          capabilities: { operations: [providerTemplateOperation(id)], permissions: ['process'] },
        },
        null,
        2,
      )}\n`,
      'package.json': `${JSON.stringify(
        {
          name: `notrecode-plugin-${id}`,
          version: '0.1.0',
          private: true,
          type: 'module',
          description,
          dependencies: { '@notrecode/agent-runtimes': '*' },
        },
        null,
        2,
      )}\n`,
      'src/identity.ts': `/**
 * Who this adapter is, in one place: the rest of the plugin reads these three fields instead of repeating a name.
 */
export const identity = {
  /** The protocol id the runtime resolves, and the agent id \`agents.list\` shows. */
  id: '${id}',
  /** The executable this adapter speaks to, resolved on \`PATH\`. */
  binary: '${id}',
  /** The model label a usage entry carries when your CLI does not report one. */
  defaultModel: '${id}-default',
} as const
`,
      'src/protocol.ts': adapterSource,
      'src/operation.ts': `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { Effect, Schema } from 'effect'
import { protocol } from './protocol.ts'

/**
 * The adapter, answerable: \`notre ops run ${providerTemplateOperation(id)} '{}'\` shows the protocol id, the binary and the
 * arguments one unnamed turn would pass, which is the first thing to check after installing this plugin.
 */
export const adapter = defineOperation({
  id: '${providerTemplateOperation(id)}',
  kind: 'query',
  description: 'Reports the CLI adapter this plugin drives: its protocol id, binary, model label and the arguments one unnamed turn passes. Starts no process.',
  input: Schema.Struct({}),
  output: Schema.Struct({ id: Schema.String, binary: Schema.String, defaultModel: Schema.String, args: Schema.Array(Schema.String) }),
})

export const adapterContribution = contribute(adapter).impl({
  name: 'adapter',
  run: () =>
    Effect.succeed({
      id: protocol.id,
      binary: protocol.binary,
      defaultModel: protocol.defaultModel,
      args: protocol.args({ prompt: 'hello', sessionId: null, fullAccess: false }),
    }),
})
`,
      'src/plugin.ts': `import { definePlugin } from '@notrecode/kernel/plugin'
import { externalAgentPlugin } from '@notrecode/agent-runtimes'
import { Effect } from 'effect'
import { identity } from './identity.ts'
import { adapter, adapterContribution } from './operation.ts'
import { protocol } from './protocol.ts'

/**
 * The runtime that drives this CLI: \`externalAgentPlugin\` gives it one \`agent.run\` impl under this plugin's id, the
 * agent entry \`agents.list\` shows, and the interrupt that stops the CLI's process group. \`protocols\` hands this runtime
 * its own adapter, so a provider adds itself without touching the five built-ins.
 */
const runtime = externalAgentPlugin(
  { id: identity.id, description: '${description}', protocol: identity.id, binary: identity.binary },
  { protocols: [protocol] },
)

export default definePlugin({
  id: identity.id,
  version: '0.1.0',
  operations: [...runtime.operations, adapter],
  setup: Effect.gen(function* () {
    const contributions = yield* runtime.setup
    return [...contributions, adapterContribution]
  }),
})
`,
      [`test/${id}.test.ts`]: `import { assert, describe, it } from '@effect/vitest'
import { layer } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Option } from 'effect'
import { adapter, adapterContribution } from '../src/operation.ts'
import { protocol } from '../src/protocol.ts'

/**
 * The cases \`protocolCases\` in \`@notrecode/agent-runtime-contracts/testing\` runs on every adapter, as this scaffold can
 * run them before anything is installed: one turn carries the prompt, an unknown line is no event, and the adapter is
 * answerable through a real kernel. \`src/plugin.ts\` is left out on purpose: it needs \`@notrecode/agent-runtimes\`, and
 * what it adds is the runtime, not the adapter this file proves.
 */
const host = definePlugin({
  id: '${id}-test',
  version: '0.1.0',
  operations: [adapter],
  setup: Effect.succeed([adapterContribution]),
})

describe('${id} as a provider', () => {
  it.effect('carries the prompt in its arguments, resumes a session, and writes nothing to stdin', () =>
    Effect.sync(() => {
      assert.include(protocol.args({ prompt: 'hello', sessionId: null, fullAccess: false }), 'hello')
      assert.include(protocol.args({ prompt: 'hello', sessionId: 'previous', fullAccess: false }), 'previous')
      assert.isNull(protocol.stdin('hello'))
      assert.isNotEmpty(protocol.binary)
      assert.isNotEmpty(protocol.defaultModel)
    }),
  )

  it.effect('decodes the lines it knows and is no event for the ones it does not', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(Option.getOrNull(protocol.parseLine('{"session":"s-1","text":"hi"}')), [
        { _tag: 'Session', sessionId: 's-1' },
        { _tag: 'Text', text: 'hi' },
      ])
      assert.isTrue(Option.isNone(protocol.parseLine('not json at all')))
      assert.isTrue(Option.isNone(protocol.parseLine('')))
    }),
  )

  it.effect('${providerTemplateOperation(id)} answers through the kernel', () =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const answer = yield* kernel.invoke(adapter, {})
      assert.strictEqual(answer.id, '${id}')
      assert.include(answer.args, 'hello')
    }).pipe(Effect.provide(layer([host]))),
  )
})
`,
      'README.md': `# ${title(id)}

${description}

An adapter for a CLI notrecode does not ship: the plugin adds one agent (\`${id}\`) whose turns run through the official
\`${id}\` binary, and nothing reads or copies that CLI's tokens.

## What to change

1. \`src/identity.ts\` — the protocol id, the binary on \`PATH\`, and the model label usage falls back to.
2. \`src/protocol.ts\` — \`args\`, \`stdin\` and \`parseLine\` for your CLI's own stream. \`parseLine\` returns the events a
   line carries (\`Session\`, \`Text\`, \`Reasoning\`, \`ToolCall\`, \`ToolResult\`, \`Usage\`, \`Failure\`, \`RateLimits\`) and
   \`None\` for anything it does not know; the shape is \`ExternalProtocol\` in \`@notrecode/agent-runtime-contracts/protocol\`.
3. \`notrecode.plugin.json\` — the description, and the permissions your CLI needs.

## Test, then install

1. Test: \`vitest run --root .\` (the scaffold linked \`node_modules\` to the NOTREcode it was created with).
2. The contract suite, once the runtime is installed: \`protocolCases\` from \`@notrecode/agent-runtime-contracts/testing\`
   is what any adapter passes, built-in or third-party.
3. Install: \`notre plugins install <this directory>\`. The manifest declares the \`process\` permission, because a runtime
   spawns your CLI; after installing, \`notre agents list\` shows \`${id}\` and
   \`notre ops run ${providerTemplateOperation(id)} '{}'\` shows the adapter this plugin drives.
`,
    }
  })
