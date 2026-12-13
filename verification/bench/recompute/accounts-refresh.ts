/**
 * What `accounts.refresh` costs for an account whose quota read keeps failing (a CLI that exits before answering): the
 * quota read and then the status read, or both at once. Fake provider CLIs from the plugin's tests, both TTLs at 1 ms so
 * every refresh reads again.
 *
 *   node verification/bench/recompute/accounts-refresh.ts [refreshes=10]
 *
 * JSON line, no timing assertion.
 */
import { Effect } from 'effect'
import { accountsAdd, accountsRefresh } from '../../../plugins/ai-accounts/src/contracts.ts'
import { accountsKernel, fakeCli, scratch } from '../../../plugins/ai-accounts/test/harness.ts'

const refreshes = Number(globalThis.process.argv[2] ?? 10)

const program = Effect.gen(function* () {
  const where = yield* scratch
  const { kernel } = yield* accountsKernel({
    accounts: {
      cli: fakeCli(where.fakeCli, { 'codex-1': { loggedIn: true, appServerError: 'Error: failed to initialize sqlite state runtime' } }),
      statusTtlMs: 1,
      quotaTtlMs: 1,
    },
  })
  yield* kernel.invoke(accountsAdd, { id: 'codex-1', kind: 'codex' })
  yield* kernel.invoke(accountsRefresh, {})
  const samples: Array<number> = []
  for (let refresh = 0; refresh < refreshes; refresh++) {
    const start = performance.now()
    yield* kernel.invoke(accountsRefresh, {})
    samples.push(performance.now() - start)
  }
  samples.sort((left, right) => left - right)
  console.log(JSON.stringify({ refreshes, medianMs: Math.round((samples[Math.floor(samples.length / 2)] ?? 0) * 10) / 10 }))
}).pipe(Effect.scoped)

Effect.runPromise(program)
