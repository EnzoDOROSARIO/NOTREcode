/**
 * The keys of a card's shared panels, read by the server (`card-panel.ts`) and the card on the page (`ui/card.ts`). A
 * card's values live in one panel per card, the thread's `@` values in one more panel per thread:
 *
 * - `var/<name>`: a variable of the scope, as the person set it. Its first value is not stored: the program gives it.
 * - `locked`, `answered`: the card was answered in `once` mode, and the labels it answered with, oldest first.
 * - `closed`: a later message the person wrote closed the card.
 */

export const cardKind = 'notreui-card'
export const threadKind = 'notreui-thread'
/** The one panel of a thread's `@` values. */
export const threadPanel = 'vars'
export const varPrefix = 'var/'
export const lockedKey = 'locked'
export const answeredKey = 'answered'
export const closedKey = 'closed'
