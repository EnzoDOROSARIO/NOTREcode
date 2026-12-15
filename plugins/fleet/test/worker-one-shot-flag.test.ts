import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { joinOptionsOf } from '../src/cli/worker.ts'
import { joinInputOf } from '../src/worker-main.ts'

/**
 * `--one-shot` reaches the daemon from both command paths, as `--no-keep-awake` does: the standalone
 * `node plugins/fleet/src/worker-main.ts` that `tooling/test-remote` starts, and `notre worker join`. A harness worker
 * must not print the fleet's retirement advice when its own run drains it, whichever path started it.
 */

const commandConfig = (overrides: { readonly oneShot: boolean }) => ({
  url: 'ws://coordinator.test:7340',
  token: 'enrollment-token',
  id: 'worker-1',
  home: Option.none<string>(),
  slots: 1,
  cacheMaxBytes: Option.none<number>(),
  cacheMaxRuns: Option.none<number>(),
  keepRunDirectories: false,
  noKeepAwake: false,
  tools: Option.none<string>(),
  labels: Option.none<string>(),
  ...overrides,
})

describe('--one-shot reaches the join from both command paths', () => {
  it('the standalone `worker join` command carries the flag onto the daemon input', () => {
    assert.isTrue(joinInputOf(commandConfig({ oneShot: true })).oneShot)
    assert.isFalse(joinInputOf(commandConfig({ oneShot: false })).oneShot, 'a fleet worker keeps the enrollment advice')
  })

  it('the plugin CLI command carries the same flag', () => {
    assert.isTrue(joinOptionsOf({ url: 'ws://coordinator.test:7340', token: 'enrollment-token', flags: { oneShot: true } }).oneShot)
    assert.isFalse(joinOptionsOf({ url: 'ws://coordinator.test:7340', token: 'enrollment-token', flags: {} }).oneShot)
  })
})
