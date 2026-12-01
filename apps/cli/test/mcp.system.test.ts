import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { mcpPlugin } from '@maocode/mcp/plugin'
import { mcpServersAdd } from '@maocode/mcp/contracts'
import { layerEnvSecrets } from '@maocode/runtime'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { scratch } from './harness.ts'

const ToolOutput = Schema.Struct({ text: Schema.String })

describe('mao mcp serve', () => {
  it.live(
    'an MCP client spawns `mao mcp serve`, registers its exposed tools as operations, creates a thread and lists it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const main = path.join(import.meta.dirname, '..', 'src', 'main.ts')
        // MCP callers' writes ask first unless the installation runs with full access.
        yield* (yield* FileSystem.FileSystem).writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ approvals: { mode: 'full-access' } }))
        const kernel = yield* makeKernel([mcpPlugin({ connectTimeout: '20 seconds' })])
        const status = yield* kernel.invoke(mcpServersAdd, {
          server: {
            name: 'mao',
            transport: { _tag: 'Stdio', command: 'node', args: [main, 'mcp', 'serve'], env: { MAOCODE_HOME: dirs.home, MAOCODE_PROJECT: dirs.project } },
          },
        })
        assert.strictEqual(status.state, 'connected', status.error ?? '')
        assert.includeMembers([...status.operations], ['mcp.mao.threads.create', 'mcp.mao.threads.list', 'mcp.mao.tools.list'])
        // A model reading the tool list gets the operation's description, not its JSON Schema: the description has to name
        // the text part's shape itself, or a caller guesses at `parts` and the server rejects the message.
        const messageTool = (yield* kernel.operations).find(operation => operation.id === 'mcp.mao.messages.send')
        assert.isDefined(messageTool, 'mao mcp serve exposes messages.send as a tool')
        const descriptor = messageTool?.description ?? ''
        assert.include(descriptor, '"_tag": "Text"')
        assert.include(descriptor, '"text"')
        yield* kernel.invokeEncoded('mcp.mao.threads.create', { title: 'made over MCP' })
        const page = yield* kernel.invokeEncoded('mcp.mao.threads.list', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ToolOutput)))
        assert.include(page.text, 'made over MCP')
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            SqlitePlatform.node({ filename: ':memory:' }),
            NodeServices.layer,
            layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
          ),
        ),
      ),
    // Spawns the real CLI, which boots every capability before it answers `initialize`.
    30_000,
  )
})
