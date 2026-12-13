import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { workspaceJjBuiltin } from '../src/builtin.ts'

describe('the workspace-jj entry', () => {
  /**
   * A server started without a project still keeps thread workspaces: each thread names its own folder, and the
   * Workspaces panel the page offers reads `workspaces.list`, which only the full plugin serves. The project is read at
   * setup, so resolving the entry needs none.
   */
  it.live('serves the thread workspaces whatever the project, under its own id', () =>
    Effect.gen(function* () {
      assert.strictEqual(workspaceJjBuiltin.id, 'workspace-jj')
      const config = Schema.decodeUnknownSync(workspaceJjBuiltin.config)({})
      const plugins = yield* Effect.promise(() => workspaceJjBuiltin.load(config))
      const operations = plugins.flatMap(plugin => (plugin.operations ?? []).map(operation => operation.id))
      assert.includeMembers(operations, ['workspaces.list', 'workspaces.integrate', 'workspaces.remove', 'vcs.log'])
    }),
  )
})
