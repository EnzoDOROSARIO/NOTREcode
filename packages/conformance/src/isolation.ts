import { makeKernel, type Plugin } from '@maocode/kernel'
import { type IsolationGrant, type IsolationOptions, makePluginHost } from '@maocode/plugin-host'
import { Cause, Effect, Exit, FileSystem, Path } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { ChildProcessSpawner } from 'effect/process'
import { type CheckResult, type Finding, Results } from './report.ts'
import type { SmokeCall } from './runtime-checks.ts'

/** How an installed plugin runs untrusted: its content directory, entry and the grant its manifest asks for. */
export interface IsolationTarget {
  /** The plugin's content root; the child may read all of it. Its imports must resolve from there (`effect`, `@maocode/kernel`). */
  readonly directory: string
  /** The entry module, relative to `directory`. */
  readonly entry: string
  /** The grant the user would give: exactly what the manifest's `capabilities.access` requests. */
  readonly grant: IsolationGrant
  /** Encoded calls that must succeed through the bridge. */
  readonly smoke?: ReadonlyArray<SmokeCall>
  /** Plugins the child's operations need on the host side (they run in-process, as built-ins would). */
  readonly requires?: ReadonlyArray<Plugin<never>>
  readonly options?: IsolationOptions
}

/**
 * `isolated-grants`: the plugin loads as an installed plugin does without `trusted` — a `node --permission` child with
 * only `grant` — through the plugin host's generated-shim path, its operations register on the host kernel, and each
 * smoke call succeeds across the bridge.
 */
export const checkIsolatedGrants = (options: {
  readonly id: string
  readonly version: string
  readonly operations: ReadonlyArray<string>
  readonly target: IsolationTarget
  /** In-process plugins the host kernel serves beside the child: the target's requirements and a `tools.exposed` base. */
  readonly base: ReadonlyArray<Plugin<never>>
}): Effect.Effect<CheckResult, never, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const work = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-conformance-' })
      const shims = path.join(work, 'installed')
      yield* fs.makeDirectory(shims, { recursive: true })
      const root = path.relative(shims, yield* fs.realPath(options.target.directory))
      const spec = { id: options.id, version: options.version, root, entry: options.target.entry, grant: options.target.grant }
      yield* fs.writeFileString(path.join(shims, `${options.id}.plugin.ts`), `export const isolated = ${JSON.stringify(spec)}\n`)
      const kernel = yield* makeKernel(options.base)
      const host = yield* makePluginHost({
        kernel,
        sources: [{ name: 'installed', directory: shims }],
        historyDirectory: path.join(work, 'history'),
        base: options.base,
        ...(options.target.options === undefined ? {} : { isolation: options.target.options }),
      })
      const outcome = yield* Effect.exit(host.reload)
      const findings: Array<Finding> = []
      const fix = 'Request every capability the plugin uses in capabilities.access of maocode.plugin.json, and make its imports resolve from its own directory.'
      if (Exit.isFailure(outcome)) {
        findings.push({ severity: 'error', message: 'the plugin host failed to load it', fix })
        return Results.of('isolated-grants', findings)
      }
      if (outcome.value._tag !== 'Reloaded') {
        const reason = 'reason' in outcome.value ? String(outcome.value.reason) : outcome.value._tag
        findings.push({ severity: 'error', message: `the isolated load ended ${outcome.value._tag}: ${reason.slice(0, 600)}`, fix })
        return Results.of('isolated-grants', findings)
      }
      const registered = new Set((yield* kernel.operations).map(operation => operation.id))
      for (const id of options.operations)
        if (!registered.has(id)) findings.push({ severity: 'error', operation: id, message: 'not registered by the isolated child', fix })
      const calls = yield* Effect.forEach(options.target.smoke ?? [], call =>
        Effect.map(Effect.exit(kernel.invokeEncoded(call.operation, call.input)), (exit): ReadonlyArray<Finding> =>
          Exit.isSuccess(exit) ? [] : [{ severity: 'error', operation: call.operation, message: 'the smoke call failed across the bridge', fix }],
        ),
      )
      findings.push(...calls.flat())
      return Results.of('isolated-grants', findings, `grant ${JSON.stringify(options.target.grant)}`)
    }).pipe(
      Effect.catchCause(cause =>
        Effect.succeed(
          Results.of('isolated-grants', [
            {
              severity: 'error',
              message: `the isolated host failed: ${Cause.pretty(cause).split('\n')[0] ?? 'unknown'}`.slice(0, 600),
              fix: 'Check that the plugin directory exists and its requirements load in-process (the base plugins).',
            },
          ]),
        ),
      ),
      Effect.provide(Digest.layerWebCrypto),
      Effect.withSpan('conformance isolated-grants', { attributes: { plugin: options.id } }),
    ),
  )
