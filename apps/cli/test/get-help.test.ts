import { assert, describe, it } from '@effect/vitest'
import { refuseLinkHelper } from '@notrecode/assist/cli/get-help'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { devicesRevoke, RelayFailure } from '@notrecode/relay/contracts'
import { Effect } from 'effect'
import { callerOf } from '../src/caller.ts'
import { bufferedOutput } from '../src/output.ts'

/** A relay whose device store cannot revoke: the refusal must say the device is still paired, never that it is revoked. */
const stuckRelay = definePlugin({
  id: 'fixture-stuck-relay',
  version: '1.0.0',
  operations: [devicesRevoke],
  setup: Effect.succeed([
    contribute(devicesRevoke).impl({
      name: 'stuck',
      run: () => Effect.fail(new RelayFailure({ message: 'the device store is locked', hint: 'Retry once the store is free.' })),
    }),
  ]),
})

describe('notre get-help: refusing a helper that paired through a link', () => {
  it.effect('a revoke that fails says so with the command that revokes by hand, never "revoked"', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([stuckRelay])
      const output = yield* bufferedOutput
      yield* refuseLinkHelper({ caller: callerOf(kernel), deviceId: 'dev_stuck', terminalClosed: false }).pipe(Effect.provide(output.layer))
      const screen = yield* output.stderr
      assert.notInclude(screen, 'device is revoked')
      assert.include(screen, 'the device store is locked')
      assert.include(screen, 'notre devices revoke dev_stuck --yes')
    }),
  )
})
