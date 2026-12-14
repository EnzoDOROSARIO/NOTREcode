import { whenLoaded } from '@notrecode/kernel/when-loaded'
import type { Plugin } from '@notrecode/kernel/plugin'
import { exposeTools, type Exposure } from '@notrecode/runtime-contracts/exposure'
import { Effect } from 'effect'

/**
 * The harness catalog's observability rows ride on the plugin setup each built-in entry builds, contributed here rather
 * than from the plugin modules: those load in every observability unit test, and pulling the exposure contract into them
 * would grow its fan-in past its cap (G15). The rows themselves are imported dynamically by each `load` (a built-in entry
 * may import only settings Schemas and manifests statically: `packages/runtime/test/builtin-imports.test.ts`), so a boot
 * that keeps tracing, health, usage or decisions off never evaluates them.
 */
export class ObservabilityCatalog {
  static withRows<R>(name: string, rows: ReadonlyArray<Exposure>, plugin: Plugin<R>): Plugin<R> {
    return {
      id: plugin.id,
      version: plugin.version,
      operations: plugin.operations ?? [],
      setup: Effect.map(plugin.setup, contributions => [...contributions, whenLoaded(exposeTools({ name: `${name}-catalog`, defaults: true, entries: rows }))]),
    }
  }
}
