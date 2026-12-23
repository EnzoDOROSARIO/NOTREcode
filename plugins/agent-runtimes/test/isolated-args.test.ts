import { assert, describe, it } from '@effect/vitest'
import { claudeCodeProtocol, codexProtocol, opencodeProtocol, piProtocol } from '../src/index.ts'

const base = { prompt: 'hi', sessionId: null, fullAccess: true } as const

describe('an isolated turn starts its CLI without the profile around it', () => {
  it('Claude Code: safe mode, a sandboxed shell for a contestant and no tool for a judge', () => {
    const contestant = claudeCodeProtocol.args({ ...base, isolation: 'workspace' })
    assert.include(contestant, '--safe-mode')
    assert.notInclude(contestant.join(' '), 'bypassPermissions')
    assert.include(contestant.join(' '), '"allowUnsandboxedCommands":false')
    const judge = claudeCodeProtocol.args({ ...base, isolation: 'no-tools' })
    assert.include(judge, '--safe-mode')
    assert.strictEqual(judge[judge.indexOf('--tools') + 1], '')
    assert.notInclude(claudeCodeProtocol.args(base), '--safe-mode')
  })

  it('Codex: no user config, no skills, and no tool feature for a judge', () => {
    const contestant = codexProtocol.args({ ...base, isolation: 'workspace' }).join(' ')
    assert.include(contestant, '--ignore-user-config')
    assert.include(contestant, 'skills.include_instructions=false')
    assert.notInclude(contestant, 'danger-full-access')
    const judge = codexProtocol.args({ ...base, isolation: 'no-tools' }).join(' ')
    assert.include(judge, 'shell_tool')
    assert.include(judge, 'read-only')
    assert.notInclude(codexProtocol.args(base).join(' '), '--ignore-user-config')
  })

  it('OpenCode: an empty config directory and permissions that deny what the turn may not do', () => {
    const contestant = opencodeProtocol.isolated?.('workspace', '/scratch')
    assert.strictEqual(contestant?.['OPENCODE_CONFIG_DIR'], '/scratch')
    assert.include(contestant?.['OPENCODE_CONFIG_CONTENT'], '"external_directory":"deny"')
    assert.strictEqual(opencodeProtocol.isolated?.('no-tools', '/scratch')['OPENCODE_CONFIG_CONTENT'], '{"permission":{"*":"deny"}}')
  })

  it('a CLI with no such switch declares none, so its turn is refused', () => {
    assert.isUndefined(piProtocol.isolated)
  })
})
