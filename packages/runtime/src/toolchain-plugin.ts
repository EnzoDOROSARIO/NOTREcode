import { contribute, definePlugin } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { PluginControl } from './plugin-control.ts'
import { toolchainPlan, toolchainRequirements, toolchainUpgrade } from './toolchain-contracts.ts'
import { ToolchainOperations } from './toolchain-operations.ts'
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
    {
      _tag: 'Tool',
      operation: toolchainPlan.id,
      cli: { path: ['toolchain', 'plan'] },
      render: {
        _tag: 'Text',
        lines: [
          '[[{skipped|yes:this host cannot spawn a process, so no tool was read}]]',
          { each: 'tools', lines: ['{tool|pad:6}{version|default:-|pad:10}{status|pad:11}floor {minimum}'] },
          {
            each: 'plans',
            lines: [
              '',
              '{tool} {state|map:below=is below,missing=is missing} {minimum}:',
              { each: 'steps', lines: ['  {command|join: }{needsRoot|yes:  (writes the system tree: run it with sudo yourself)}'] },
            ],
          },
          '',
          '{upgrades|yes:`mao toolchain upgrade <tool>` previews the first step that needs no root; --apply runs it}{upgrades|no:`mao toolchain upgrade <tool>` previews a step; `mao config set doctor.toolchainUpgrade true` lets --apply run it}',
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: toolchainUpgrade.id,
      cli: { path: ['toolchain', 'upgrade'], positional: ['tool'] },
      render: {
        _tag: 'Text',
        lines: [
          '{applied|no:would run}{applied|yes:ran} {step.command|join: } ({tool} {before|default:absent}, floor {minimum})',
          '[[{applied|guard}{tool} now {after|default:absent}{met|yes:, meets the floor}{met|no:, still below the floor}]]',
          '[[{output}]]',
          'next: {next}',
        ],
      },
    },
  ],
})

/**
 * The developer tools a host is held to, as operations every channel reaches: the same `Toolchain` the doctor's `tools`
 * check reads, so a person, an agent and the doctor see one table, and the fix side of that check (`toolchain.plan`,
 * `toolchain.upgrade`). Loaded by the `doctor` built-in beside the doctor; `upgrades` is its `toolchainUpgrade` setting.
 */
export const toolchainPlugin = (settings: { readonly upgrades: boolean }) =>
  definePlugin({
    id: 'toolchain',
    version: '0.1.0',
    operations: [toolchainRequirements, toolchainPlan, toolchainUpgrade],
    setup: Effect.gen(function* () {
      const control = yield* PluginControl
      const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
      // A host without a process service (a Worker, a browser) has no toolchain to read or raise.
      const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner)
      const contributions = [
        contribute(toolchainRequirements).impl({ name: 'runtime', run: () => Toolchain.table.pipe(Effect.provideContext(services)) }),
        contribute(toolchainPlan).impl({
          name: 'runtime',
          run: () => ToolchainOperations.plan({ spawner, upgrades: settings.upgrades }).pipe(Effect.provideContext(services)),
        }),
        contribute(toolchainUpgrade).impl({
          name: 'runtime',
          run: input => ToolchainOperations.upgrade({ spawner, upgrades: settings.upgrades, input }).pipe(Effect.provideContext(services)),
        }),
      ]
      // `tools.exposed` belongs to the mcp built-in; marking without it would target an operation this generation lacks.
      return (yield* control.active).builtin.includes('mcp') ? [...contributions, exposures] : contributions
    }),
  })
