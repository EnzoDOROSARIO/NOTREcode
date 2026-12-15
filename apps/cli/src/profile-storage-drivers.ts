import type { StorageDriver } from '@notrecode/storage'
import { Context } from 'effect'

/**
 * Storage drivers a boot adds beside `sqlite` (`storage.driver` picks one). A test hands in a driver of its own to count
 * what a command reads (`apps/cli/test/command-budget.system.test.ts`); a real boot adds none, so it opens the one
 * database it did before. Its own module because knip counts an export a test alone reads as unused, and `apps/cli`'s cap
 * for those is zero.
 */
export const ProfileStorageDrivers = Context.Reference<ReadonlyArray<StorageDriver>>('notrecode/cli/StorageDrivers', {
  defaultValue: () => [],
})
