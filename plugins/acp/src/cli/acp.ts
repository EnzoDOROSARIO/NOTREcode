import type { AcpServeOptions } from '@maocode/acp'
import { cliKernel, defineCliCommand } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'

/**
 * The plugin's options: a flag that was not passed is left out rather than set to `undefined`
 * (`exactOptionalPropertyTypes`), so `agent.run` keeps its own default.
 */
const serveOptions = (services: { readonly kernel: AcpServeOptions['kernel']; readonly project: string }, flags: Flags): AcpServeOptions => {
  const base = { kernel: services.kernel, project: services.project }
  const withAgent: AcpServeOptions = flags.agent === undefined ? base : { ...base, agent: flags.agent }
  return flags.model === undefined ? withAgent : { ...withAgent, model: flags.model }
}

const flags = Schema.Struct({
  agent: Schema.optionalKey(Schema.String.annotate({ description: 'Agent id (default: the configured default agent).' })),
  model: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Model id, e.g. anthropic/claude-sonnet-4-5, or offline/default to try without an account.',
    }),
  ),
})
type Flags = typeof flags.Type

/**
 * `mao acp`: the harness as an Agent Client Protocol agent on stdin/stdout. Zed, Cursor and Goose start it as a custom
 * agent (`command: "mao", args: ["acp"]`); each ACP session is a maocode thread and each prompt is a normal turn. Every
 * capability boots (a prompt may call any tool) and plugin files load as configured — the manifest row omits
 * `capabilities` and the command asks for the installation's `plugins.load` — like `mao mcp serve`; stdout carries only
 * JSON-RPC lines, diagnostics go to stderr.
 *
 * The editor spawned this process, so its turns must run here: the profile comes from `CliKernel` (this process's
 * kernel, project and participant), and a run told to go elsewhere refuses in the command's own words.
 */
export const serve = defineCliCommand({
  args: Schema.Struct({}),
  flags,
  prepare: () => Effect.succeed({ pluginLoad: 'config' as const, value: undefined }),
  run: ({ flags }) =>
    Effect.flatMap(cliKernel, services =>
      Effect.flatMap(
        Effect.promise(() => import('@maocode/acp')),
        acp => acp.serveStdio(serveOptions(services, flags)),
      ),
    ),
})
