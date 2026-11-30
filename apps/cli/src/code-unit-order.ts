/**
 * Orders command words by UTF-16 code unit. `localeCompare` would build an ICU collator on its first call, in front of every
 * help screen and alias table; command words are lowercase ASCII, where both orders agree.
 */
export const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)
