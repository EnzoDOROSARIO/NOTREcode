import { Effect, Schema } from 'effect'

/** A Worker has no zstd: cold segments are packed and read on the Node or Bun server that keeps their files. */
export class ZstdUnavailable extends Schema.TaggedError<ZstdUnavailable>()('ZstdUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

// The message carries the next step too: the cold segment error that wraps it keeps only the message.
const unavailable = new ZstdUnavailable({
  message: 'this runtime has no zstd, so it cannot pack or read cold segments: run the archive on the Node or Bun server that keeps them',
  hint: 'Run the archive on the Node or Bun server that keeps the segments.',
})

/** `#zstd` in a Worker build (workerd has no `node:zlib`): every segment write and read fails with the same next step. */
export const packed = (_text: string): Effect.Effect<Uint8Array, ZstdUnavailable> => Effect.fail(unavailable)

export const unpacked = (_bytes: Uint8Array): Effect.Effect<Uint8Array<ArrayBuffer>, ZstdUnavailable> => Effect.fail(unavailable)
