import { describe, expect, it } from '@effect/vitest'
import { Redacted } from 'effect'
import type { ServerConfig } from '../src/contracts/servers.ts'
import { SecretBlanking } from '../src/secret-blanking.ts'

const remote = (url: string): ServerConfig => ({ name: 'docs', transport: { _tag: 'Http', url } })

const blanked = (config: ServerConfig, text: string) => SecretBlanking.blanker(SecretBlanking.hiddenValues(config, {})).text(text)

describe('the secrets of an MCP server, blanked out of what it answers', () => {
  it('blanks the address sign-in as written, decoded and encoded again', () => {
    const config = remote('https://reader:a+b%21c@example.test/mcp')
    const text = blanked(config, 'raw a+b%21c, decoded a+b!c, encoded a%2Bb!c, user reader')
    expect(text).toBe('raw (hidden), decoded (hidden), encoded (hidden), user (hidden)')
  })

  it('keeps a sign-in with a malformed escape as written instead of failing the connection', () => {
    const config = remote('https://reader:100%zz@example.test/mcp')
    expect(blanked(config, 'denied for 100%zz')).toBe('denied for (hidden)')
  })

  it('blanks only the resolved values of secret references, in text and in every string of the content', () => {
    const config: ServerConfig = {
      name: 'files',
      transport: { _tag: 'Stdio', command: 'files-server', env: { TOKEN: 'secret:FILES_TOKEN', MODE: 'plain' } },
    }
    const blank = SecretBlanking.blanker(SecretBlanking.hiddenValues(config, { TOKEN: Redacted.make('sample-token'), MODE: Redacted.make('plain') }))
    expect(blank.text('token sample-token in plain mode')).toBe('token (hidden) in plain mode')
    expect(blank.json([{ type: 'text', text: 'sample-token' }])).toEqual([{ type: 'text', text: '(hidden)' }])
  })

  it('never matches a short secret inside the marker a longer one left', () => {
    const blank = SecretBlanking.blanker([Redacted.make('long-secret'), Redacted.make('hid')])
    expect(blank.text('long-secret and hid')).toBe('(hidden) and (hidden)')
  })
})
