import { describe, expect, it } from 'vitest'
import { redactText } from '../src/redaction.ts'

describe('redaction', () => {
  it('removes common credential shapes', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
    const input = [
      'key sk-ant-api03-abcdefghijklmnopqrstuv',
      'gh ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      `jwt ${jwt}`,
      'aws AKIAABCDEFGHIJKLMNOP',
      'Authorization: Bearer abcdefghijklmnop1234',
      'password = "hunter22hunter"',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----',
    ].join('\n')
    const result = redactText(input, [])
    for (const secret of ['sk-ant-api03', 'ghp_abc', jwt, 'AKIAABCD', 'abcdefghijklmnop1234', 'hunter22hunter', 'MIIabc'])
      expect(result.text).not.toContain(secret)
    expect(result.text).toContain('password = "[REDACTED:secret]"')
    expect(result.count).toBe(7)
  })

  it('redacts caller-supplied literals and ignores too-short ones', () => {
    const result = redactText('db pass is c0rrect-h0rse and id abc', ['c0rrect-h0rse', 'abc'])
    expect(result.text).toBe('db pass is [REDACTED:secret] and id abc')
    expect(result.count).toBe(1)
  })

  it('leaves ordinary code alone', () => {
    const code = 'const token = parseToken(input)\nfunction tokenize(source) { return source.split(" ") }'
    const result = redactText(code, [])
    expect(result.text).toBe(code)
    expect(result.count).toBe(0)
  })

  it('redacts tokenized URLs', () => {
    const result = redactText('open https://example.test/run?token=s3cr3t-value&job=42', [])
    expect(result.text).toBe('open https://example.test/run?token=[REDACTED]&job=42')
    expect(result.count).toBe(1)
  })
})
