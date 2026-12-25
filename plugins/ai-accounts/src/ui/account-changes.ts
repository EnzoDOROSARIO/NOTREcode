import { Codecs } from '@notrecode/kernel/codecs'
import { changeSignals } from '@notrecode/web-plugin/change-signals'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { Option, Schema, type Stream } from 'effect'
import { type AccountChange, accountsWatch } from '../contracts.ts'

const changeOf = Schema.decodeUnknownOption(Codecs.json(accountsWatch.output))

/** The `accounts.watch` changes `accept` names, as `changeSignals` follows them. */
export const accountWatch = (accept: (change: AccountChange['change']) => boolean) => ({
  id: accountsWatch.id,
  about: (event: Schema.Json) => Option.exists(changeOf(event), ({ change }) => accept(change)),
})

/**
 * One signal per burst of the `accounts.watch` changes a view draws, and one when the connection is back after a drop
 * (`changeSignals`): the chips skip a reading that only moved its time, the panel skips the threads an account works for.
 */
export const accountChanges = (accept: (change: AccountChange['change']) => boolean): Stream.Stream<void, never, KernelClient> =>
  changeSignals({ watch: [accountWatch(accept)] })
