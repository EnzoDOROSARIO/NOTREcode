import { assert, describe, it } from '@effect/vitest'
import { OperationDenied, ResolutionError } from '@notrecode/kernel/errors'
import { Effect } from 'effect'
import { loadPaletteTools } from '../src/web/views/palette-tools.ts'

/**
 * A palette row for an operation the stock web credential may not run: `tools.list` offers every exposed operation, the
 * server serves fewer, and the transport refuses the rest (`packages/transport/src/exposure.ts`). That refusal used to
 * reach the form as the raw wire error, ending in "add it to server.expose with `notre config set …`" — a config edit the
 * person reading a web page cannot make and did not ask for. It now names the operation, says this browser session may
 * not run it, and gives the one command that can; `palette.effect.test.ts` shows it on the form.
 */

/** The refusal the transport sends for an operation outside this credential's grant, as `ensureExposed` builds it. */
const refused = new OperationDenied({
  operationId: 'threads.create',
  by: 'transport',
  reason: 'threads.create is not exposed by this server',
  hint: `Add threads.create to server.expose with \`notre config set server.expose '["@default","threads.create"]'\`, or call it in-process.`,
})

const message = "threads.create — this browser session may not run it. Run `notre tool threads.create '<json>'` on the host, supplying the tool input."

describe('a palette action this browser session may not run', () => {
  it.effect('is presented with the operation, the refusal and the command that can run it', () =>
    Effect.gen(function* () {
      const { failureOf } = yield* loadPaletteTools
      assert.strictEqual(failureOf(refused), message)
    }),
  )

  it.effect('keeps every other failure to its own description', () =>
    Effect.gen(function* () {
      const { failureOf } = yield* loadPaletteTools
      const guarded = new OperationDenied({ operationId: 'accounts.list', by: 'guard', reason: 'the policy refused it' })
      assert.strictEqual(
        failureOf(guarded),
        'the policy refused it — this install does not allow it; ask the owner to expose it, or ⌘K › Traces to see the refusal',
        'a policy denial is not a missing grant',
      )
      assert.strictEqual(
        failureOf(new ResolutionError({ operationId: 'accounts.list', kind: 'MissingImpl', involved: [], message: 'nobody serves it' })),
        'nobody serves it — retry, or ⌘K › Traces to see why',
      )
      assert.strictEqual(failureOf(new Error('boom')), 'Request failed; retry, or reload the page.')
    }),
  )
})
