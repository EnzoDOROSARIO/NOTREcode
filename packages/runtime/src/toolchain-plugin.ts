import { contribute, definePlugin } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { PluginControl } from './plugin-control.ts'
import { toolchainRequirements } from './toolchain-contracts.ts'
import { Toolchain } from './toolchain.ts'

/** `mao toolchain …`: the generated commands, MCP tools, agent tools and palette actions of the toolchain operations. */
const exposures = exposeTools({
  name: 'toolchain',
  entries: [
    {
      _tag: 'Tool',
      operation: toolchainRequirements.id,
      cli: { path: ['toolchain', 'requirements'] },
      render: {
        _tag: 'Text',
        lines: [
          { each: 'requirements', lines: ['{tool|pad:6}{minimum|pad:10}{required|yes:required}{required|no:optional}[[  raised by package.json {raisedBy}]]'] },
          '[[floors raised in {projectFile}]]',
          { each: 'unreadable', lines: ['! {field} `{value}`: {hint}'] },
        ],
      },
    },
  ],
})

/**
 * The developer tools a host is held to, as operations every channel reaches: the same `Toolchain` the doctor's `tools`
 * check reads, so a person, an agent and the doctor see one table. Loaded by the `doctor` built-in beside the doctor.
 */
export const toolchainPlugin = definePlugin({
  id: 'toolchain',
  version: '0.1.0',
  operations: [toolchainRequirements],
  setup: Effect.gen(function* () {
    const control = yield* PluginControl
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
    const contributions = [contribute(toolchainRequirements).impl({ name: 'runtime', run: () => Toolchain.table.pipe(Effect.provideContext(services)) })]
    // `tools.exposed` belongs to the mcp built-in; marking without it would target an operation this generation lacks.
    return (yield* control.active).builtin.includes('mcp') ? [...contributions, exposures] : contributions
  }),
})
