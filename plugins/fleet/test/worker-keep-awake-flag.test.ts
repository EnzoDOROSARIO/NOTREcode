import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { joinOptionsOf } from '../src/cli/worker.ts'
import { joinInputOf } from '../src/worker-main.ts'

/**
 * `--no-keep-awake` is the one flag mapped twice: `notre worker join` (`cli/worker.ts`, the plugin's CLI command) and the
 * standalone `node plugins/fleet/src/worker-main.ts` both turn it into the daemon's `keepAwake`. A worker that holds a
 * laptop awake has to be off for both, so each mapping is a function beside the object it builds and this test reads it
 * without joining a coordinator.
 */

/** The `worker-join` command's whole config, as `effect/cli` hands it over: every flag present, `Option.none()` when unset. */
const commandConfig = (overrides: { readonly noKeepAwake: boolean }) => ({
  url: 'ws://coordinator.test:7340',
  token: 'enrollment-token',
  id: 'worker-1',
  home: Option.none<string>(),
  slots: 1,
  cacheMaxBytes: Option.none<number>(),
  cacheMaxRuns: Option.none<number>(),
  keepRunDirectories: false,
  tools: Option.none<string>(),
  labels: Option.none<string>(),
  ...overrides,
})

describe('--no-keep-awake reaches the join from both command paths', () => {
  it('the plugin CLI command turns `--no-keep-awake` into a daemon that may sleep', () => {
    assert.isFalse(joinOptionsOf({ url: 'ws://coordinator.test:7340', token: 'enrollment-token', flags: { noKeepAwake: true } }).keepAwake)
    assert.isTrue(
      joinOptionsOf({ url: 'ws://coordinator.test:7340', token: 'enrollment-token', flags: {} }).keepAwake,
      'without the flag the daemon holds the machine awake',
    )
  })

  it('the standalone `worker join` command turns the same flag into the same option', () => {
    assert.isFalse(joinInputOf(commandConfig({ noKeepAwake: true })).keepAwake)
    assert.isTrue(joinInputOf(commandConfig({ noKeepAwake: false })).keepAwake, 'without the flag the daemon holds the machine awake')
  })
})
