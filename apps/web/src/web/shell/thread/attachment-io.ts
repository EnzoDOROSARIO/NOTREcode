import { HtmlFiles } from '@effect/ui/html'
import { Effect, Schema } from 'effect'
import { KernelClient } from '../../kernel-client.ts'
import { maxBytes } from '../../views/attachments.ts'

/**
 * Loaded on first use (reading a picked, dropped or pasted file, or a thumbnail to draw), so the shell's chunk carries
 * neither the file reader nor this operation's schema. Picking itself is `HtmlFiles.pick`, a Command of the thread view.
 */

/**
 * The page's view of `artifacts.get`'s output: only what a thumbnail needs, not the plugin's contracts. Called by id:
 * the transport refuses a stand-in contract whose fingerprint differs from the server's.
 */
const decodeArtifact = Schema.decodeUnknownEffect(
  Schema.Struct({ artifact: Schema.Struct({ mediaType: Schema.String }), base64: Schema.NullOr(Schema.String) }),
)

/** Reads files into pending attachments; files over the limit are reported by name instead. */
export const readFiles = (files: ReadonlyArray<globalThis.File>) =>
  Effect.gen(function* () {
    const fitting = files.filter(file => file.size <= maxBytes)
    const tooLarge = files.filter(file => file.size > maxBytes).map(file => file.name)
    const items = yield* Effect.forEach(fitting, file =>
      Effect.map(HtmlFiles.readAsDataUrl(file), dataUrl => ({
        name: file.name === '' ? 'pasted' : file.name,
        mediaType: file.type === '' ? 'application/octet-stream' : file.type,
        size: file.size,
        dataUrl,
      })),
    )
    return { items, tooLarge }
  })

/** One thumbnail as a data URL, through the same operation agents and the CLI use. */
export const loadThumb = (client: KernelClient['Service'], uri: string) =>
  client.invokeById('artifacts.get', { id: uri.slice('artifact:'.length), include: 'base64' }).pipe(
    Effect.flatMap(decodeArtifact),
    Effect.map(found => (found.base64 === null ? '' : `data:${found.artifact.mediaType};base64,${found.base64}`)),
  )
