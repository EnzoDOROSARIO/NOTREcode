import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { accountsAdd, accountsRefresh } from '../src/contracts.ts'
import { accountsKernel, sentinel, withEnv } from './harness.ts'

const rollingReset = '2026-11-21T15:00:00.000Z'
const weeklyReset = '2026-11-23T00:00:00.000Z'
const monthlyReset = '2026-12-01T00:00:00.000Z'

const body = (weekly: { readonly status: string; readonly percent: number }) =>
  JSON.stringify({
    usage: {
      rolling: { status: 'ok', percent: 30, resetsAt: rollingReset },
      weekly: { ...weekly, resetsAt: weeklyReset },
      monthly: { status: 'ok', percent: 20, resetsAt: monthlyReset },
    },
  })

const fixture = (responseBody: string, status = 200) =>
  Effect.gen(function* () {
    const calls: Array<{ readonly url: string; readonly authorized: boolean }> = []
    const httpClient = HttpClient.make(request =>
      Effect.sync(() => {
        calls.push({ url: request.url, authorized: request.headers.authorization === `Bearer ${sentinel}` })
        return HttpClientResponse.fromWeb(request, new Response(responseBody, { status }))
      }),
    )
    const { kernel } = yield* accountsKernel({ httpClient })
    yield* kernel.invoke(accountsAdd, { id: 'go', kind: 'api', provider: 'opencode-go', secret: 'secret:GO_KEY' })

    return { kernel, calls }
  })

const withKey = withEnv({ HOME: '/nonexistent', GO_KEY: sentinel })

describe('OpenCode Go usage windows', () => {
  it.effect('reads the Go key account’s three windows from the usage endpoint', () =>
    Effect.gen(function* () {
      const { kernel, calls } = yield* fixture(body({ status: 'ok', percent: 50 }))
      const [view] = yield* kernel.invoke(accountsRefresh, {})
      assert.deepStrictEqual(calls, [{ url: 'https://opencode.ai/inference/go/v1/usage', authorized: true }])
      assert.include(view?.quota, { state: 'known', exhausted: false, remainingPercent: 50 })
      assert.deepStrictEqual(
        view?.quota?.windows.map(window => window.id),
        ['rolling', 'weekly', 'monthly'],
      )
    }).pipe(withKey),
  )

  it.effect('marks the account exhausted until the reset of a rate-limited weekly window', () =>
    Effect.gen(function* () {
      const { kernel } = yield* fixture(body({ status: 'rate-limited', percent: 100 }))
      const [view] = yield* kernel.invoke(accountsRefresh, {})
      assert.include(view?.quota, { state: 'known', exhausted: true, exhaustedUntil: Date.parse(weeklyReset), remainingPercent: 0 })
    }).pipe(withKey),
  )

  it.effect('reports the 403 message when the key has no Go plan', () =>
    Effect.gen(function* () {
      const { kernel } = yield* fixture(
        JSON.stringify({ type: 'error', error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' } }),
        403,
      )
      const [view] = yield* kernel.invoke(accountsRefresh, {})
      assert.include(view?.quota, { state: 'unknown' })
      assert.match(view?.quota?.reason ?? '', /subscription required/)
    }).pipe(withKey),
  )
})
