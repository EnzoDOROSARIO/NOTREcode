/**
 * The registry stores contributions and plans for every operation type, so their types are erased there and
 * restored at the typed edges (`contribute`, `Kernel.invoke`). This is the only place that crossing happens.
 */
// oxlint-disable-next-line antislop/require-safety-comment-for-type-assertion -- documented above
export const erase = <A>(value: unknown): A => value as A
