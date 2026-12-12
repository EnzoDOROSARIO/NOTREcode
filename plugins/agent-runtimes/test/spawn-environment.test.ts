import { assert, describe, it } from '@effect/vitest'
import { spawnEnvironment } from '../src/process.ts'

describe('the environment a CLI child spawns with', () => {
  it('a null profile variable clears the inherited one instead of passing undefined, which fails the spawn', () => {
    const environment = spawnEnvironment({
      environment: { CLAUDE_CONFIG_DIR: '/profile/claude-work', ANTHROPIC_API_KEY: null },
      // A resolved profile may leave the cleared name out altogether: the null itself is what clears the caller's copy.
      profile: { CLAUDE_CONFIG_DIR: '/profile/claude-work' },
      terminal: { ANTHROPIC_API_KEY: 'ambient-key-must-not-reach-the-cli', PATH: '/usr/bin' },
      gateway: {},
    })
    // The child's environment Schema takes strings: an `undefined` value would fail the spawn with a SchemaError.
    assert.deepStrictEqual(environment, { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/profile/claude-work' })
  })

  it('takes the profile over the terminal, and the MCP gateway last', () => {
    assert.deepStrictEqual(
      spawnEnvironment({
        environment: { CLAUDE_CONFIG_DIR: '/profile/claude-work' },
        profile: { CLAUDE_CONFIG_DIR: '/profile/claude-work' },
        terminal: { CLAUDE_CONFIG_DIR: '/ambient/claude', PATH: '/usr/bin' },
        gateway: { NOTRE_THREAD_ID: 'thread-1' },
      }),
      { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/profile/claude-work', NOTRE_THREAD_ID: 'thread-1' },
    )
  })

  it('starts from the protocol defaults, which the terminal and the profile override', () => {
    assert.deepStrictEqual(
      spawnEnvironment({
        protocol: { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '14400000', SHARED: 'protocol' },
        environment: {},
        profile: { SHARED: 'profile' },
        terminal: { PATH: '/bin' },
        gateway: {},
      }),
      { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '14400000', SHARED: 'profile', PATH: '/bin' },
    )
  })
})
