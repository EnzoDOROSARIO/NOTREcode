import { Predicate } from 'effect'

/** What Chromium and Firefox, Safari, and Vite (a stylesheet) say of code that could not be fetched. */
const cutOffWords = /dynamically imported module|Importing a module script failed|Unable to preload CSS/iu

/**
 * Whether an `import()` was cut off, as opposed to code that arrived and is wrong: only the words tell, because code that
 * calls what does not exist throws a `TypeError` too. Asking again for code that is wrong answers the same.
 */
export const wasCutOff = (cause: unknown): boolean => Predicate.isError(cause) && (cutOffWords.test(cause.message) || wasCutOff(cause.cause))
