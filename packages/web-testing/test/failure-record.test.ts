import { assert, describe, it } from '@effect/vitest'
import { printable } from '../src/failure-record.ts'

describe('what a failed browser session prints', () => {
  it('covers tokens, passwords, cookies and the values of secret variables, and keeps the rest', () => {
    const environment = { NOTRECODE_TOKEN: 'plain-words-of-a-token', HOME: '/home/someone' }
    const secrets = ['tok-in-a-link', 'served-password', 'session-in-a-cookie', 'bearer-value-of-a-session', 'plain-words-of-a-token']
    const text = [
      `page http://127.0.0.1:4000/login?token=${secrets[0]}&thread=t1`,
      `{"state":"running","password":"${secrets[1]}"}`,
      `set-cookie: notrecode=${secrets[2]}; HttpOnly`,
      `authorization: Bearer ${secrets[3]}`,
      `stderr: started with ${secrets[4]} in /home/someone`,
    ].join('\n')
    const printed = printable(text, environment)
    for (const secret of secrets) assert.notInclude(printed, secret)
    for (const kept of ['http://127.0.0.1:4000/login', 'thread=t1', '"state":"running"', 'in /home/someone']) assert.include(printed, kept)
  })
})
