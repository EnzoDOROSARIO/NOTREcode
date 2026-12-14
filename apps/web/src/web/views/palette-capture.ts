import type { TransportClient } from '@notrecode/transport/client'
import { Effect, Schema } from 'effect'
import { MentionTemplating } from '@notrecode/threads/web/mention-templates'

/**
 * What a palette scope's create made (`PaletteScope.capture`): the operation its row named, with the input its declaration
 * built (the typed title, the picked column), answered as one row per item at the declaration's `list` (default: the
 * answer itself). The palette draws those rows to confirm the write and open what it made, instead of closing on it.
 */
export const captureItems = (input: {
  readonly client: TransportClient
  readonly operation: string
  readonly input: Schema.Json
  readonly list?: string | undefined
}) =>
  input.client.invokeById(input.operation, input.input).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)),
    Effect.map(answer => MentionTemplating.listAt(answer, input.list)),
  )
