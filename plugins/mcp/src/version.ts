import { ContentHash } from '@notrecode/kernel/hash'

/** Enough to tell tool schemas apart in an operation version: the shared 32-bit content address. */
export const versionOf = (parts: ReadonlyArray<string>) => `1.0.0+${ContentHash.short(parts.join('\n'))}`
