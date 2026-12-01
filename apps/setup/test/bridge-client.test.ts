import { describe, expect, it } from '@effect/vitest'
import type { SetupBridgeFailure } from '@maocode/discover-ui/adapters'
import { Cause, Effect } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { SetupBridge } from '../src/bridge-client.ts'

/** The address the page was served from: every route resolves against it, so the client never guesses a host. */
const page = new URL('http://bridge.test/api/setup/')

/** One call as the page's transport received it: the URL, the method, the CSRF header, the JSON body, the cookie mode. */
interface Called {
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | undefined
  readonly credentials: string | undefined
}

const headersOf = (headers: RequestInit['headers']): Readonly<Record<string, string>> => {
  if (headers === undefined) return {}
  if (headers instanceof Headers) return Object.fromEntries(headers.entries())
  if (Array.isArray(headers)) return Object.fromEntries(headers)
  return headers
}

const bodyOf = (body: RequestInit['body']): string | undefined => {
  if (typeof body === 'string') return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  return undefined
}

/** A fetch that answers what a case wants and records what the page asked for. */
const fetchReturning = (answer: { readonly status?: number; readonly body: string; readonly contentType?: string }) => {
  const calls: Array<Called> = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: headersOf(init?.headers),
      body: bodyOf(init?.body),
      credentials: init?.credentials,
    })
    return new Response(answer.body, { status: answer.status ?? 200, headers: { 'content-type': answer.contentType ?? 'application/json' } })
  }
  return { calls, fetch: fetch satisfies typeof globalThis.fetch }
}

/**
 * The page's transport as main.ts provides it: the real fetch client over this origin's cookies, with the fetch
 * function a case records. Only the wire is a fake; the client, its headers, its bodies and its decoding are the app's.
 */
const through = <A, E>(transport: { readonly fetch: typeof globalThis.fetch }, effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
  effect.pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, transport.fetch),
    Effect.provideService(FetchHttpClient.RequestInit, { credentials: 'same-origin' }),
  )

/** The failure a route answered with, as the page reads it: two lines, not the cause's printed shape (the tag only). */
const failureOf = (transport: { readonly fetch: typeof globalThis.fetch }, effect: Effect.Effect<unknown, SetupBridgeFailure, HttpClient.HttpClient>) =>
  Effect.runPromise(Effect.flip(through(transport, effect)))

describe('the bridge client', () => {
  it('repeats the CSRF token on every call after the exchange, reads included', async () => {
    const review = fetchReturning({ body: JSON.stringify({ planId: 'plan-1', preview: { settings: [] } }) })
    const request = { target: 'installation', document: { format: 'maocode.config' } } as const
    await Effect.runPromise(through(review, SetupBridge.client({ base: page, csrf: 'csrf-token' }).review(request)))
    expect(review.calls[0]?.headers['x-maocode-csrf']).toBe('csrf-token')
    expect(review.calls[0]?.method).toBe('POST')
    expect(review.calls[0]?.url).toBe('http://bridge.test/api/setup/review')
    expect(review.calls[0]?.body).toBe(JSON.stringify(request))
    // The bridge's session cookie is http-only, so the page can only reach it by asking fetch to send this origin's.
    expect(review.calls[0]?.credentials).toBe('same-origin')
    // The bridge refuses a read without the token too: a state read names this installation's configuration.
    const state = fetchReturning({ body: JSON.stringify({ diff: { groups: [], count: 0 }, profiles: null }) })
    await Effect.runPromise(through(state, SetupBridge.client({ base: page, csrf: 'csrf-token' }).state()))
    expect(state.calls[0]?.headers['x-maocode-csrf']).toBe('csrf-token')
    expect(state.calls[0]?.method).toBe('GET')
    expect(state.calls[0]?.url).toBe('http://bridge.test/api/setup/state')
  })

  it('keeps the bridge refusal and its next step instead of a status number', async () => {
    const drift = fetchReturning({
      status: 409,
      body: JSON.stringify({ error: 'the configuration changed since you reviewed it', hint: 'Review again, then apply.' }),
    })
    const failure = await failureOf(drift, SetupBridge.client({ base: page, csrf: 'csrf' }).apply('plan-1'))
    expect(failure._tag).toBe('SetupBridgeFailure')
    expect(failure.message).toBe('the configuration changed since you reviewed it')
    expect(failure.hint).toBe('Review again, then apply.')
  })

  it('refuses a shape it does not know with a reload hint', async () => {
    const wrong = fetchReturning({ body: JSON.stringify({ unexpected: true }) })
    const failure = await failureOf(wrong, SetupBridge.client({ base: page, csrf: 'csrf' }).state())
    expect(failure._tag).toBe('SetupBridgeFailure')
    expect(failure.message).toContain('state')
    expect(failure.hint).toContain('Reload the page')
  })

  // A dev server, a proxy or the wrong port answers with HTML: the page used to read that as JSON and hand the template
  // to a typed route, so the reader saw "Unexpected token '<'". The answer is decoded at the boundary now.
  it('fails an answer of HTML as a SetupBridgeFailure that names the route and the reload', async () => {
    const html = fetchReturning({ body: '<!doctype html><html><body><div id="setup"></div></body></html>', contentType: 'text/html' })
    const failure = await failureOf(html, SetupBridge.client({ base: page, csrf: 'csrf' }).state())
    expect(failure._tag).toBe('SetupBridgeFailure')
    expect(failure.message).toContain('state')
    expect(failure.hint).toContain('Reload the page')
  })

  it('explains an unreachable bridge as a stopped server, not a bug', async () => {
    const offline: typeof globalThis.fetch = async () => {
      throw new Error('connection refused')
    }
    const failure = await failureOf({ fetch: offline }, SetupBridge.client({ base: page, csrf: 'csrf' }).state())
    expect(failure._tag).toBe('SetupBridgeFailure')
    expect(failure.hint).toContain('mao setup --web')
  })

  // A defect has no message for a person and no advice in it: the page still has to say what to do, not print a stack.
  it('renders a defined hint for a defect no route reported', async () => {
    const failure = SetupBridge.failureOf(Cause.die(new Error('x')))
    expect(failure.hint).toBeDefined()
    expect(failure.hint).toContain('Reload the page')
    expect(failure.message).toBeDefined()
    expect(failure.message).not.toContain('x')
  })

  it('exchanges the fragment token for a session once', async () => {
    const session = fetchReturning({ body: JSON.stringify({ csrf: 'csrf-token', expiresAt: 1 }) })
    const exchanged = await Effect.runPromise(through(session, SetupBridge.exchange({ base: page, bootstrap: 'abc' })))
    expect(exchanged.csrf).toBe('csrf-token')
    expect(session.calls[0]?.body).toBe(JSON.stringify({ bootstrap: 'abc' }))
    expect(session.calls[0]?.headers['x-maocode-csrf']).toBeUndefined()
  })

  it('ends the session with a DELETE on the session route', async () => {
    const ended = fetchReturning({ body: JSON.stringify({ finished: true }) })
    await Effect.runPromise(through(ended, SetupBridge.client({ base: page, csrf: 'csrf-token' }).finish()))
    expect(ended.calls.map(call => call.method + ' ' + new URL(call.url).pathname)).toEqual(['DELETE /api/setup/session'])
    expect(ended.calls[0]?.headers['x-maocode-csrf']).toBe('csrf-token')
  })

  it('names a stored key by reference and store, never by value', () => {
    expect(SetupBridge.storedLine({ alias: 'anthropic', reference: 'secret:ANTHROPIC_API_KEY', store: 'keyring' })).toBe(
      'stored anthropic as secret:ANTHROPIC_API_KEY in keyring',
    )
  })

  it('reads the detected logins and adopts exactly the one id it is given', async () => {
    const listed = fetchReturning({
      body: JSON.stringify({ logins: [{ kind: 'claude', adoptable: true, account: null, hint: 'adopt it' }], pending: 1, settled: false, accounts: [] }),
    })
    const answer = await Effect.runPromise(through(listed, SetupBridge.logins({ base: page, csrf: 'csrf-token' }).read()))
    expect(answer.pending).toBe(1)
    expect(answer.logins[0]?.kind).toBe('claude')
    expect(listed.calls[0]?.url).toBe('http://bridge.test/api/setup/accounts')
    expect(listed.calls[0]?.method).toBe('GET')
    // A read names this machine's logins, so it repeats the token like every other call.
    expect(listed.calls[0]?.headers['x-maocode-csrf']).toBe('csrf-token')

    const adopted = fetchReturning({ body: JSON.stringify({ adopted: ['claude-default'], skipped: [] }) })
    const outcome = await Effect.runPromise(through(adopted, SetupBridge.logins({ base: page, csrf: 'csrf' }).adopt('claude')))
    expect(outcome.adopted).toEqual(['claude-default'])
    expect(adopted.calls[0]?.url).toBe('http://bridge.test/api/setup/accounts/adopt')
    expect(adopted.calls[0]?.body).toBe(JSON.stringify({ id: 'claude' }))
  })

  it('keeps the refusal of an id this machine never detected, and its next step', async () => {
    const unknown = fetchReturning({
      status: 404,
      body: JSON.stringify({ error: 'no nope login was detected on this machine', hint: 'Reload the setup page to see the logins detected now.' }),
    })
    const failure = await failureOf(unknown, SetupBridge.logins({ base: page, csrf: 'csrf' }).adopt('nope'))
    expect(failure.message).toBe('no nope login was detected on this machine')
    expect(failure.hint).toBe('Reload the setup page to see the logins detected now.')
  })
})
