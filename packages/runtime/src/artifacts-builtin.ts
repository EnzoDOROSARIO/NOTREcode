import { ArtifactsOptions as ArtifactsConfig } from '@notrecode/artifacts/options'
import { Host } from '@notrecode/host'
import { definePlugin } from '@notrecode/kernel'
import { Effect, Path } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { nodeDns } from './lazy-dns.ts'
import { RuntimeConfig } from './config.ts'
import { PluginControl } from './plugin-control.ts'
import { Secrets } from './secrets.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * Content-addressed artifacts and message attachments (`artifacts.*`). On by default: attaching an image or a file is
 * part of a first chat, and the plugin spends nothing on its own (one migration and an expiry sweep at start). Bytes go
 * under `<home>/artifacts` unless `store: 'sqlite'` or `store: 'r2'` (whose credentials are `secret:` references resolved
 * by the runtime's Secrets); relative attachment paths resolve against the project.
 */
export const artifactsBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'artifacts',
    description: 'Files and images as content-addressed artifacts: message attachments, tool screenshots, size limits and retention.',
    enabledByDefault: true,
    // Imported with the config Schema only; the plugin module loads when the entry is enabled.
    config: ArtifactsConfig,
    manifest: {
      tags: ['storage'],
      area: 'data',
      name: 'Artifacts',
      requires: { plugins: ['threads'] },
      capabilities: { operations: ['artifacts.*'], permissions: ['fs', 'net'] },
    },
    load: async config => {
      const { artifactsPlugin } = await loadPlugin('@notrecode/artifacts')
      // A Node host can dial the address the guard approved (`node:http` with a guarded resolver); a host without one
      // keeps the guard-then-fetch order of the platform client.
      const { layerNodeHttpOptions } = await import('@effect/platform-node/NodeHttpClient')
      return [
        definePlugin({
          id: 'artifacts',
          version: '0.1.0',
          operations: (await import('@notrecode/artifacts/contracts')).operations,
          setup: Effect.gen(function* () {
            const control = yield* PluginControl
            const path = yield* Path.Path
            const active = yield* control.active
            const secrets = yield* Secrets
            return yield* artifactsPlugin({
              ...config,
              root: path.join(control.home, 'artifacts'),
              baseDir: control.project ?? undefined,
              // `tools.exposed` belongs to the mcp built-in; marking without it would target an operation this generation lacks.
              expose: active.builtin.includes('mcp'),
              // Only the installation's own identity reads `path` sources anywhere; token, relay and MCP callers are remote.
              localParticipant: (yield* RuntimeConfig).participant,
              platform: (yield* Host).platform,
              dns: nodeDns,
              // The guarded download dials the address `nodeDns` resolved for the guard, never a second answer.
              pinnedHttp: lookup => layerNodeHttpOptions({ lookup }),
              // `store: 'r2'` keeps its credentials as references; they resolve here, server-side, never in config.
              resolveSecret: ref => secrets.resolve(ref),
            }).setup
          }),
        }),
      ]
    },
  })
