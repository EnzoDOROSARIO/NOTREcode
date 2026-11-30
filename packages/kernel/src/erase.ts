import type { AnyOperation } from './operation.ts'

/**
 * A value of an operation's own type, after the registry erased it: `AnyOperation` narrows every operation to its
 * erased form, so its input type is the widest one the kernel can still name. Erasing stays here; the typed edges
 * (`contribute`, `Kernel.invoke`) restore the real type.
 */
export type ErasedValue = AnyOperation['input']['Type']

/**
 * The wire form of an erased operation's input: what a transport carries before the operation's own schema decodes it.
 * `invokeEncoded`/`streamEncoded` find their operation by id, so the input cannot be typed statically; encoding and
 * decoding happen at `EncodedBoundary`, which is the one place that parses it.
 */
export type ErasedEncoded = AnyOperation['input']['Encoded']

/**
 * The registry stores contributions and plans for every operation type, so their types are erased there and
 * restored at the typed edges (`contribute`, `Kernel.invoke`). This is the only place that crossing happens.
 */
// oxlint-disable-next-line antislop/require-safety-comment-for-type-assertion -- documented above
export const erase = <A>(value: ErasedValue): A => value as A
