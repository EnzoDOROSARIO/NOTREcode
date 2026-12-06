import { describe, expect, it } from '@effect/vitest'
import { ServerProblems } from '../src/server-problem.ts'

/**
 * Owner round 38 item 8 (r38-img10): a failed server read its raw error three times, ending in an operation id. The
 * plugin turns a connection failure into what a person reads (`summary`, no command or operation name) and the one
 * action that fixes it (`fix`); the raw message stays in `error` for agents and the CLI.
 */
describe('a server problem in plain words', () => {
  it('an address nothing answers on is unreachable, and retrying is the fix', () => {
    expect(ServerProblems.of({ transport: 'http', target: 'http://127.0.0.1:9/mcp', failure: { _tag: 'Failed', message: 'MCP HTTP request failed' } })).toEqual(
      {
        summary: 'Can’t reach the server',
        fix: 'retry',
        detail: 'MCP HTTP request failed',
      },
    )
    expect(
      ServerProblems.of({ transport: 'http', target: 'https://example.test/mcp', failure: { _tag: 'Failed', message: 'connect ECONNREFUSED\n  at socket' } }),
    ).toEqual({ summary: 'Can’t reach the server', fix: 'retry', detail: 'connect ECONNREFUSED\n  at socket' })
  })

  it('a program that is not there asks for its command to be changed', () => {
    expect(ServerProblems.of({ transport: 'stdio', target: 'npx -y @scope/server', failure: { _tag: 'Failed', message: 'spawn npx ENOENT' } })).toEqual({
      summary: 'Can’t start npx: not found on the server',
      fix: 'edit',
      detail: 'spawn npx ENOENT',
    })
  })

  it('a refusal as unauthorized asks for a sign-in, a missing secret for an edit, a timeout for a retry', () => {
    expect(ServerProblems.of({ transport: 'http', target: 'https://example.test/mcp', failure: { _tag: 'Unauthorized' } })).toEqual({
      summary: 'Needs you to sign in',
      fix: 'sign-in',
      detail: 'The server answered 401 Unauthorized.',
    })
    expect(
      ServerProblems.of({ transport: 'http', target: 'https://example.test/mcp', failure: { _tag: 'MissingSecret', message: 'secret:GITHUB is not set' } }),
    ).toEqual({ summary: 'A secret it needs is not set', fix: 'edit', detail: 'secret:GITHUB is not set' })
    expect(
      ServerProblems.of({ transport: 'stdio', target: 'node server.js', failure: { _tag: 'Failed', message: 'TimeoutException: timed out after 10s' } }),
    ).toEqual({
      summary: 'Didn’t answer in time',
      fix: 'retry',
      detail: 'TimeoutException: timed out after 10s',
    })
  })

  it('anything else says it could not connect, never the raw message or an operation id', () => {
    const problem = ServerProblems.of({ transport: 'stdio', target: 'node server.js', failure: { _tag: 'Failed', message: 'weird: mcp.servers.refresh' } })
    expect(problem).toMatchObject({ summary: 'Couldn’t connect', fix: 'retry' })
  })

  it('a connection that dropped after it worked says so', () => {
    expect(ServerProblems.lost).toMatchObject({ summary: 'Connection lost', fix: 'retry' })
  })
})
