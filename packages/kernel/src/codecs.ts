import { Schema } from 'effect'

/**
 * One JSON codec per Schema, built once. Everything that crosses a process boundary speaks the same encoding
 * (`Schema.toCodecJson`), but `Schema.toCodecJson` builds a new Schema — and a new compiled codec — on each call, so a
 * boundary that called it per element or per call paid for a fresh codec every time, and two boundaries that encode the
 * same operation held two codecs for one value.
 *
 * Keyed weakly by the Schema itself: an operation's `input`, `output` and `error` are module-level values, so the kernel
 * boundary, the transport, the SDK and replay share one codec per Schema. A plugin generation that declares a new Schema
 * gets a fresh entry, and a retired one is collected with its codec.
 */
/** The JSON codec of one Schema, with that Schema's own value and error channels. */
type JsonCodec<S extends Schema.Top> = ReturnType<typeof Schema.toCodecJson<S>>

export class Codecs {
  private static readonly codecs = new WeakMap<Schema.Top, unknown>()

  /** The JSON codec of `schema`: the same object on every call, for the same Schema. */
  static json<S extends Schema.Top>(schema: S): JsonCodec<S> {
    const known = Codecs.codecs.get(schema)
    if (known !== undefined) {
      // SAFETY: the entry was built from this very Schema, and the map is keyed by that Schema's identity, so it is the
      // codec `S` names; `unknown` is only what one map over every Schema can hold.
      return known as JsonCodec<S>
    }
    const built = Schema.toCodecJson(schema)
    Codecs.codecs.set(schema, built)
    return built
  }
}
