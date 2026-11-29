import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SetupBridge } from '../src/bridge-client.ts'

interface Called {
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | undefined
}

/** A fetch that answers what a case wants and records what the page asked for. */
const fetchReturning = (answer: { readonly status?: number; readonly body: unknown }) => {
  const calls: Array<Called> = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      // SAFETY: the client only ever passes the plain object it builds, never a Headers instance.
      headers: (init?.headers ?? {}) as Readonly<Record<string, string>>,
      body: typeof init?.body === 'string' ? init.body : undefined,
    })
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'content-type': 'application/json' } })
  }
  // SAFETY: a fake fetch with the same parameters and a Response return value; nothing reads Request/Response internals.
  return { calls, fetch: fetch as typeof globalThis.fetch }
}

describe('the bridge client', () => {
  it('repeats the CSRF token on every call after the exchange, reads included', async () => {
    const review = fetchReturning({ body: { planId: 'plan-1', preview: { settings: [] } } })
    const state = fetchReturning({ body: { diff: { groups: [], count: 0 }, profiles: null } })
    const client = SetupBridge.client({ fetch: review.fetch, csrf: 'csrf-token' })
    await Effect.runPromise(client.review({ target: 'installation', document: { format: 'maocode.config' } }))
    expect(review.calls[0]?.headers['x-maocode-csrf']).toBe('csrf-token')
    expect(review.calls[0]?.method).toBe('POST')
    expect(review.calls[0]?.url).toBe('/api/setup/review')
    // The bridge refuses a read without the token too: a state read names this installation's configuration.
    const reader = SetupBridge.client({ fetch: state.fetch, csrf: 'csrf-token' })
    await Effect.runPromise(reader.state())
    expect(state.calls[0]?.headers['x-maocode-csrf']).toBe('csrf-token')
    expect(state.calls[0]?.method).toBe('GET')
  })

  it('keeps the bridge refusal and its next step instead of a status number', async () => {
    const drift = fetchReturning({ status: 409, body: { error: 'the configuration changed since you reviewed it', hint: 'Review again, then apply.' } })
    const outcome = await Effect.runPromiseExit(SetupBridge.client({ fetch: drift.fetch, csrf: 'csrf' }).apply('plan-1'))
    expect(outcome._tag).toBe('Failure')
    if (outcome._tag !== 'Failure') return
    expect(outcome.cause.toString()).toContain('Review again, then apply.')
  })

  it('refuses a shape it does not know with a reload hint', async () => {
    const wrong = fetchReturning({ body: { unexpected: true } })
    const outcome = await Effect.runPromiseExit(SetupBridge.client({ fetch: wrong.fetch, csrf: 'csrf' }).state())
    expect(outcome._tag).toBe('Failure')
    if (outcome._tag !== 'Failure') return
    expect(outcome.cause.toString()).toContain('Reload the page')
  })

  it('answers a finish that reaches fetch through an object, the way a browser brand-checks it', async () => {
    // Chrome's fetch throws "Illegal invocation" when its receiver is not the window: the client must never call an
    // injected fetch as a method of its own options object, or finishing a setup cannot stop the bridge.
    const calls: Array<string> = []
    // oxlint-disable-next-line antislop/no-unknown-parameters -- the `this` is the receiver under test, not unparsed input.
    const branded = function (this: unknown, input: RequestInfo | URL) {
      if (this !== globalThis) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation")
      calls.push(String(input))
      return Promise.resolve(new Response(JSON.stringify({ finished: true }), { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    // SAFETY: a fake fetch with the same parameters and a Response return value; nothing reads Request/Response internals.
    const fetch = branded as typeof globalThis.fetch
    await Effect.runPromise(SetupBridge.client({ fetch, csrf: 'csrf-token' }).finish())
    expect(calls).toEqual(['/api/setup/session'])
  })

  it('explains an unreachable bridge as a stopped server, not a bug', async () => {
    const offline: typeof globalThis.fetch = async () => {
      throw new Error('connection refused')
    }
    const outcome = await Effect.runPromiseExit(SetupBridge.client({ fetch: offline, csrf: 'csrf' }).state())
    expect(outcome._tag).toBe('Failure')
    if (outcome._tag !== 'Failure') return
    expect(outcome.cause.toString()).toContain('mao setup --web')
  })

  it('exchanges the fragment token for a session once', async () => {
    const session = fetchReturning({ body: { csrf: 'csrf-token', expiresAt: 1 } })
    const exchanged = await Effect.runPromise(SetupBridge.exchange({ fetch: session.fetch, bootstrap: 'abc' }))
    expect(exchanged.csrf).toBe('csrf-token')
    expect(session.calls[0]?.body).toBe(JSON.stringify({ bootstrap: 'abc' }))
    expect(session.calls[0]?.headers['x-maocode-csrf']).toBeUndefined()
  })

  it('names a stored key by reference and store, never by value', () => {
    expect(SetupBridge.storedLine({ alias: 'anthropic', reference: 'secret:ANTHROPIC_API_KEY', store: 'keyring' })).toBe(
      'stored anthropic as secret:ANTHROPIC_API_KEY in keyring',
    )
  })

  it('reads the detected logins and adopts exactly the one id it is given', async () => {
    const listed = fetchReturning({
      body: { logins: [{ kind: 'claude', adoptable: true, account: null, hint: 'adopt it' }], pending: 1, settled: false, accounts: [] },
    })
    const client = SetupBridge.logins({ fetch: listed.fetch, csrf: 'csrf-token' })
    const answer = await Effect.runPromise(client.read())
    expect(answer.pending).toBe(1)
    expect(answer.logins[0]?.kind).toBe('claude')
    expect(listed.calls[0]?.url).toBe('/api/setup/accounts')
    expect(listed.calls[0]?.method).toBe('GET')
    // A read names this machine's logins, so it repeats the token like every other call.
    expect(listed.calls[0]?.headers['x-maocode-csrf']).toBe('csrf-token')

    const adopted = fetchReturning({ body: { adopted: ['claude-default'], skipped: [] } })
    const outcome = await Effect.runPromise(SetupBridge.logins({ fetch: adopted.fetch, csrf: 'csrf' }).adopt('claude'))
    expect(outcome.adopted).toEqual(['claude-default'])
    expect(adopted.calls[0]?.url).toBe('/api/setup/accounts/adopt')
    expect(adopted.calls[0]?.body).toBe('{"id":"claude"}')
  })

  it('keeps the refusal of an id this machine never detected, and its next step', async () => {
    const unknown = fetchReturning({
      status: 404,
      body: { error: 'no nope login was detected on this machine', hint: 'Reload the setup page to see the logins detected now.' },
    })
    const exit = await Effect.runPromiseExit(SetupBridge.logins({ fetch: unknown.fetch, csrf: 'csrf' }).adopt('nope'))
    expect(exit._tag).toBe('Failure')
    if (exit._tag !== 'Failure') return
    expect(exit.cause.toString()).toContain('no nope login was detected on this machine')
    expect(exit.cause.toString()).toContain('Reload the setup page')
  })
})
