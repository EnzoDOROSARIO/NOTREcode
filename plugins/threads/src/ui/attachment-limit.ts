import type { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Schema } from 'effect'
import { maxBytes } from './attachments.ts'

/** A page holds a file as one base64 string, and Chrome's longest string is about 512 million characters. */
export const pageMaxBytes = 380 * 1024 * 1024

const ConfiguredValue = Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.Json })) })

/**
 * How long a file waits for the installation's limit. One the default already allows is there at once however busy the
 * server is (owner 2026-12-23: a pasted picture or long text took seconds); only a file over the default needs the answer.
 */
const waitFor = (sizes: ReadonlyArray<number>) => (sizes.some(size => size > maxBytes) ? '3 seconds' : '100 millis')

/**
 * The largest file the composer takes: this installation's `artifacts.maxBytes`, read when files of `sizes` are added so a
 * change applies to the next one, up to what a page can hold. The store's default when the read fails or takes too long:
 * the server refuses what is over its own limit anyway.
 */
export const attachmentLimit = (client: KernelClient['Service'], sizes: ReadonlyArray<number>): Effect.Effect<number> =>
  client.invokeById('config.get', { key: 'artifacts.maxBytes' }, { readOnly: true }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ConfiguredValue)),
    Effect.map(({ settings }) => {
      const value = settings[0]?.value
      return typeof value === 'number' && value > 0 ? Math.min(value, pageMaxBytes) : maxBytes
    }),
    Effect.timeout(waitFor(sizes)),
    Effect.catch(() => Effect.succeed(maxBytes)),
  )
