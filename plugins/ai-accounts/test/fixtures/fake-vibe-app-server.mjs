#!/usr/bin/env node
// A stand-in for Mistral Vibe's own `vibe-app-server` (v3.1.5): JSONL JSON-RPC over stdio, `initialize` then its
// `initialized` acknowledgement, `session/start`, `account/read`, `providerAuth/read` and `session/stop`. It stands where
// the trusted binary stands, so a test drives the real adapter through the real spawner without a subscription, and no
// test ever contacts a provider.
//
// It answers from its environment, because the adapter hands a child an environment and nothing else:
//   FAKE_VIBE_MODE         oidc | api-key | signed-out | unauthorized | oidc-not-in-account-view | unavailable |
//                          old-version | malformed | oversized | silent | no-acknowledgement   (default: oidc)
//   FAKE_VIBE_EXPECT_HOME  the Vibe home the adapter pins; "" accepts any
//   FAKE_VIBE_LOG          a file every received message is appended to, one JSON line each
//   FAKE_VIBE_VERSION      the version `initialize` announces (default 3.1.5)
//   FAKE_VIBE_PREVIEW      a key preview the account view carries; no reading, detail or hint may ever echo it
//
// Before answering it refuses what the real server would not be handed: a foreign Vibe home (exit 8), an injected API key
// (exit 7), an unforced sign-in (exit 6), a session opened with a first turn (exit 9), a session without a scratch cwd
// (exit 10) or a history limit other than 1 (exit 11). A test that gets an answer therefore knows what reached the child.
// It also answers `not_initialized` to any request before its `initialize` is acknowledged, as the connection contract does.
const mode = process.env.FAKE_VIBE_MODE ?? 'oidc'
const expectedHome = process.env.FAKE_VIBE_EXPECT_HOME ?? ''
const logPath = process.env.FAKE_VIBE_LOG ?? ''
// `old-version` reports the release before the acknowledgement this read needs.
const version = mode === 'old-version' ? '3.0.9' : (process.env.FAKE_VIBE_VERSION ?? '3.1.5')
const preview = process.env.FAKE_VIBE_PREVIEW ?? '****1234'
const sessionId = 'session-1'
const fs = process.getBuiltinModule('fs')

const refuse = (exitCode, why) => {
  process.stderr.write(`${why}\n`)
  process.exit(exitCode)
}

if (expectedHome !== '' && process.env.VIBE_HOME !== expectedHome) refuse(8, 'the Vibe home is not the one the probe pinned')
if (process.env.MISTRAL_API_KEY !== undefined) refuse(7, 'an ambient API key reached the app-server')
if (process.env.VIBE_CLI_OIDC_ENABLED !== '1') refuse(6, 'the browser sign-in is not forced')

const record = message => {
  if (logPath !== '') fs.appendFileSync(logPath, `${JSON.stringify(message)}\n`)
}

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`)

/** The account view each mode reports, in the shapes `vibe.app_server.models.AccountView` serializes. */
const accountViews = {
  oidc: { status: 'ready', plan: { kind: 'chat', name: 'INDIVIDUAL', title: 'Pro' } },
  'api-key': { status: 'ready', plan: { kind: 'api', name: 'FREE' }, api_key: { preview, scope: 'workspace', access_scope: 'shared_only' } },
  'signed-out': { status: 'missing_key' },
  unauthorized: { status: 'unauthorized' },
  'oidc-not-in-account-view': { status: 'missing_key' },
  unavailable: { status: 'unavailable' },
}

/** The redacted provider snapshot each mode reports (`vibe.app_server.provider_auth.ProviderAuthView`). */
const providerAuths = {
  oidc: { auth_kind: 'api_key', sources: [{ kind: 'cli_oidc', state: 'in_use' }] },
  'api-key': { auth_kind: 'api_key', sources: [{ kind: 'process_env', state: 'in_use' }] },
  'signed-out': { auth_kind: 'none', sources: [] },
  unauthorized: { auth_kind: 'none', sources: [] },
  'oidc-not-in-account-view': { auth_kind: 'api_key', sources: [{ kind: 'cli_oidc', state: 'available' }] },
  unavailable: { auth_kind: 'none', sources: [] },
}

let initialized = false
let acknowledged = false
let session = null

const handle = message => {
  record(message)
  if (message.method === 'initialized') {
    acknowledged = true
    return
  }
  if (message.id === undefined) return
  const reply = result => send({ jsonrpc: '2.0', id: message.id, result })
  const fail = (code, text) => send({ jsonrpc: '2.0', id: message.id, error: { code, message: text } })
  const params = message.params ?? {}

  if (!initialized) {
    if (message.method !== 'initialize') return fail('not_initialized', 'initialize must be the first request')
    if (typeof params.client_info?.name !== 'string') return fail('invalid_params', 'initialize needs a client_info name')
    initialized = true
    // A server that never answers `initialize`: the read ends at its deadline without opening a session.
    if (mode === 'no-acknowledgement') return
    return reply({ server_info: { name: 'vibe-app-server', version }, process_id: process.pid, platform_credentials: false })
  }
  if (!acknowledged) return fail('not_initialized', 'the client must acknowledge initialize with `initialized`')

  if (message.method === 'session/start') {
    if (params.first_turn != null) refuse(9, 'the probe asked the session for a turn')
    if (typeof params.agent_config?.cwd !== 'string') refuse(10, 'the session was opened without a scratch cwd')
    if (params.history_limit !== 1) refuse(11, 'the session was opened with a history limit other than 1')
    if (mode === 'malformed') return process.stdout.write('this is not a JSON-RPC message\n')
    if (mode === 'oversized') return process.stdout.write(`${'x'.repeat(200 * 1024)}\n`)
    if (mode === 'silent') return
    session = sessionId
    return reply({
      last_event_id: 0,
      state: {
        format: 'vibe.public-session-state/v1',
        event_id: 0,
        session: { id: sessionId, status: 'idle', preview: '', created_at: 0, updated_at: 0, cwd: params.agent_config.cwd },
      },
    })
  }

  if (message.method === 'account/read') {
    if (params.session_id !== session) return fail('not_found', 'no such session')
    return reply({ account: accountViews[mode] ?? accountViews.oidc })
  }

  if (message.method === 'providerAuth/read') {
    if (params.session_id !== session) return fail('not_found', 'no such session')
    const auth = providerAuths[mode] ?? providerAuths.oidc
    return reply({ auth: { model_display_name: 'Mistral Vibe', provider_name: 'mistral', api_base: 'https://api.mistral.ai', ...auth } })
  }

  if (message.method === 'session/stop') {
    session = null
    // The real server keeps serving its connection; this one ends once the close is answered and flushed.
    return process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { closed: true } })}\n`, () => process.exit(0))
  }

  if ((message.method ?? '').startsWith('turn/')) refuse(12, 'the probe started a turn')
  return fail('method_not_found', `no method ${String(message.method)}`)
}

let buffered = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffered += chunk
  let newline = buffered.indexOf('\n')
  while (newline !== -1) {
    const line = buffered.slice(0, newline)
    buffered = buffered.slice(newline + 1)
    if (line.trim() !== '') {
      try {
        handle(JSON.parse(line))
      } catch {
        refuse(4, 'the client wrote a line that is not JSON')
      }
    }
    newline = buffered.indexOf('\n')
  }
})
// A reader that already gave up gets EPIPE, which is the point of `silent` and never a test failure.
process.stdout.on('error', () => {})
