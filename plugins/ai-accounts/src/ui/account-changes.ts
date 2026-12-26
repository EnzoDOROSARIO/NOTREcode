import { watchOf } from '@notrecode/web-plugin/followed-watch'
import { type AccountChange, accountsWatch } from '../contracts.ts'

/**
 * The `accounts.watch` changes `accept` names, as a live read follows them: the chips skip a reading that only moved its
 * time, the panel skips the threads an account works for.
 */
export const accountWatch = (accept: (change: AccountChange['change']) => boolean) => watchOf(accountsWatch, { about: ({ change }) => accept(change) })
