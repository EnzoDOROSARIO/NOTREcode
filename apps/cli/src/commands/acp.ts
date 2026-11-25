import type { AcpServeOptions } from '@maocode/acp'
import { Effect } from 'effect'
import { type CliServices, withCliRuntime } from '../runtime.ts'

export interface ServeOptions {
  readonly agent: string | undefined
  readonly model: string | undefined
}

/**
 * The plugin's options: a flag that was not passed is left out rather than set to `undefined`
 * (`exactOptionalPropertyTypes`), so `agent.run` keeps its own default.
 */
const serveOptions = (services: CliServices, options: ServeOptions): AcpServeOptions => {
  const base = { kernel: services.kernel, project: services.project }
  const target: AcpServeOptions = options.agent === undefined ? base : { ...base, agent: options.agent }
  return options.model === undefined ? target : { ...target, model: options.model }
}

/**
 * `mao acp`: the harness as an Agent Client Protocol agent on stdin/stdout. Zed, Cursor and Goose start it as a custom
 * agent (`command: "mao", args: ["acp"]`); each ACP session is a maocode thread and each prompt is a normal turn. Every
 * capability boots (a prompt may call any tool) and plugin files load as configured, like `mao mcp serve`; stdout
 * carries only JSON-RPC lines, diagnostics go to stderr.
 */
const serve = (options: ServeOptions) =>
  withCliRuntime(
    services =>
      Effect.flatMap(
        Effect.promise(() => import('@maocode/acp')),
        acp => acp.serveStdio(serveOptions(services, options)),
      ),
    { pluginLoad: 'config' },
  )

export const acp = { serve }
