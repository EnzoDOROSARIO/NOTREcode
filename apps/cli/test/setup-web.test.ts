import { assert, describe, it } from '@effect/vitest'
import { setupRefusal } from '../src/commands/setup-web.ts'

const token = 'a'.repeat(48)
const request = (method: string, headers: Readonly<Record<string, string>>) => setupRefusal({ method, headers, port: 4000, token })

describe('mao setup --web refuses anything but its own page', () => {
  it('accepts the page: loopback Host, same Origin, the token', () => {
    assert.isUndefined(request('GET', { host: '127.0.0.1:4000', 'x-maocode-setup-token': token }))
    assert.isUndefined(request('POST', { host: 'localhost:4000', origin: 'http://localhost:4000', 'x-maocode-setup-token': token }))
  })

  it('refuses another Host (DNS rebinding), another Origin, a POST without Origin, a missing or wrong token', () => {
    assert.strictEqual(request('GET', { host: 'evil.example:4000', 'x-maocode-setup-token': token })?.error, 'refused Host evil.example:4000')
    assert.strictEqual(request('GET', { host: '127.0.0.1:4001', 'x-maocode-setup-token': token })?.error, 'refused Host 127.0.0.1:4001')
    assert.strictEqual(
      request('POST', { host: '127.0.0.1:4000', origin: 'http://evil.example', 'x-maocode-setup-token': token })?.error,
      'refused Origin http://evil.example',
    )
    assert.strictEqual(request('POST', { host: '127.0.0.1:4000', 'x-maocode-setup-token': token })?.error, 'refused a request without an Origin')
    assert.strictEqual(request('GET', { host: '127.0.0.1:4000' })?.error, 'missing or wrong setup token')
    assert.strictEqual(request('GET', { host: '127.0.0.1:4000', 'x-maocode-setup-token': `${token.slice(1)}b` })?.error, 'missing or wrong setup token')
    assert.include(request('GET', { host: '127.0.0.1:4000' })?.hint ?? '', 'mao setup --web printed')
  })
})
