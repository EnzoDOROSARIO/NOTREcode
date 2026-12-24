import type { AcpServeOptions } from '@notrecode/acp'
import { cliKernel, defineCliCommand } from '@notrecode/cli-plugin'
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
      description: 'Model id, e.g. anthropic/claude-sonnet-4-5 (`notre models list` shows the ids).',
    }),
  ),
})
type Flags = typeof flags.Type

/** The ACP server package is not installed: the command names how to get it rather than a bare import failure. */
class AcpUnavailable extends Schema.TaggedError<AcpUnavailable>()('AcpUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * `notre acp`: the harness as an Agent Client Protocol agent on stdin/stdout. Zed, Cursor and Goose start it as a custom
 * agent (`command: "notre", args: ["acp"]`); each ACP session is a notrecode thread and each prompt is a normal turn. Every
 * capability boots (a prompt may call any tool) and plugin files load as configured — the manifest row omits
 * `capabilities` and the command asks for the installation's `plugins.load` — like `notre mcp serve`; stdout carries only
 * JSON-RPC lines, diagnostics go to stderr.
 *
 * The editor spawned this process, so its turns must run here: the profile comes from `CliKernel` (this process's
 * kernel, project and participant), and a run told to go elsewhere refuses in the command's own words.
 */
export const serve = defineCliCommand({
  args: Schema.Struct({}),
  flags,
  prepare: () => Effect.succeed({ pluginLoad: 'config' as const, drivesRuns: true as const, value: undefined }),
  run: ({ flags }) =>
    Effect.flatMap(cliKernel, services =>
      Effect.flatMap(
        // The ACP server is its own package: an installation that is missing it fails here, in this command's words.
        Effect.tryPromise({
          try: () => import('@notrecode/acp'),
          catch: cause =>
            new AcpUnavailable({
              message: `the ACP server could not be loaded: ${cause instanceof Error ? cause.message : String(cause)}`,
              hint: 'Reinstall notrecode so `@notrecode/acp` is there (`pnpm install` in a checkout, or re-download the release), then run `notre acp` again.',
            }),
        }),
        acp => acp.serveStdio(serveOptions(services, flags)),
      ),
    ),
})
