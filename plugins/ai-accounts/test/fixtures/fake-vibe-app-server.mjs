#!/usr/bin/env node
// Vibe 3.1.5's sessionless setup/status, driven through the real stdio runner.
const profile = process.env.VIBE_HOME?.split('/').at(-1)
if (profile === undefined || process.env.MISTRAL_API_KEY !== undefined) process.exit(1)

const send = (id, fields) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...fields })}\n`)
let stage = 0
const handle = ({ id, method, params }) => {
  if (stage === 0 && id === 1 && method === 'initialize' && params.clientInfo?.name === 'notrecode') {
    stage += 1
    return send(id, { result: { serverInfo: { name: 'vibe-app-server', version: '3.1.5' } } })
  }
  if (stage === 1 && id === undefined && method === 'initialized') {
    stage += 1
    return
  }
  if (stage !== 2 || id !== 2 || method !== 'setup/status') process.exit(2)
  stage += 1
  if (profile === 'read-failed') return send(id, { error: { code: 'unavailable', message: 'SENTINEL never expose this error' } })
  if (profile === 'odd-reply') return send(id, { result: { hasApiKey: 'yes' } })
  const activeCredentialSource =
    {
      keyed: 'vibe_home_env_file',
      oidc: 'cli_oidc',
      'ambient-keyring': 'os_keyring',
    }[profile] ?? null
  return send(id, { result: { activeCredentialSource, hasApiKey: activeCredentialSource !== null, ignored: 'SENTINEL never expose this field' } })
}

let buffered = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffered += chunk
  const lines = buffered.split('\n')
  buffered = lines.pop() ?? ''
  for (const line of lines) if (line.trim() !== '') handle(JSON.parse(line))
})
