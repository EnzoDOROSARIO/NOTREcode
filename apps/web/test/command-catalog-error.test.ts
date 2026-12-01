// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { loading, SandboxReadFailed } from '../sandbox/islands.ts'
import { pageActions, type ShellAction } from '../src/web/shell-actions.ts'
import { WebCommandCatalogError, WebCommands } from '../src/web/ui-control/commands.ts'

/**
 * The page's two catalogues fail by tag, never by a plain `Error`: a page that cannot build its command list and a sandbox
 * island that cannot load its module are recoverable failures with a next step, so `Effect.catchTag` names them. A driver
 * -- a test, a replay, an agent reading the page -- then tells "this action has no spec" from a real bug.
 */

/**
 * The catalogue read as the page's load does it, with the thrown value in the typed channel: what a caller wrapping
 * `WebCommands.of` writes, and the shape `Effect.catchTag('WebCommandCatalogError', …)` needs.
 */
const catalogue = (actions: ReadonlyArray<ShellAction>) =>
  Effect.try({
    try: () => WebCommands.of(actions),
    catch: (cause): WebCommandCatalogError =>
      cause instanceof WebCommandCatalogError
        ? cause
        : new WebCommandCatalogError({
            message: cause instanceof Error ? cause.message : String(cause),
            hint: 'Read the stack: only a `ShellAction` belongs in the catalogue, so this is a bug in shell-actions.ts.',
          }),
  })

/** One declared action no command spec covers: the row a new shell action gets before its spec is written. */
const unspecced = { ...pageActions()[0]!, name: 'nothing.declared' }

describe('the web command catalogue', () => {
  it.effect('fails an action with no spec as a tagged error naming the fix', () =>
    Effect.gen(function* () {
      const failure = yield* catalogue([unspecced]).pipe(Effect.catchTag('WebCommandCatalogError', error => Effect.succeed(error)))
      assert.instanceOf(failure, WebCommandCatalogError)
      assert.include(failure.message, 'nothing.declared')
      assert.include(failure.hint, 'apps/web/src/web/ui-control/commands.ts')
    }),
  )

  it.effect('builds the declared actions without failing', () =>
    Effect.gen(function* () {
      const declared = yield* catalogue(pageActions())
      assert.isTrue(declared.length > 0)
    }),
  )
})

describe('the sandbox', () => {
  it.effect('fails a scene island that does not load as a tagged error with a next step', () =>
    Effect.gen(function* () {
      const failure = yield* loading(() => Promise.reject(new Error('no such module'))).pipe(
        Effect.catchTag('SandboxReadFailed', error => Effect.succeed(error)),
      )
      assert.instanceOf(failure, SandboxReadFailed)
      assert.include(failure.message, 'the island did not load: Error: no such module')
      assert.include(failure.hint, 'apps/web/sandbox/islands.ts')
    }),
  )

  it.effect('answers a module that loads, so only a real failure is tagged', () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* loading(() => Promise.resolve({ scene: 'health' })), { scene: 'health' })
    }),
  )

  it('decodes its own failure: a driver reading a log sees the reason and the hint', () => {
    const decoded = Schema.decodeUnknownSync(SandboxReadFailed)({
      _tag: 'SandboxReadFailed',
      message: 'the page could not read the answer',
      hint: 'Press Replay',
    })
    assert.strictEqual(decoded.message, 'the page could not read the answer')
  })
})
