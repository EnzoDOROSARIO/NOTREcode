import { HtmlFiles } from '@effect/ui/html'
import { artifactsGet } from '@maocode/artifacts/contracts'
import { Effect } from 'effect'
import { KernelClient } from '../../kernel-client.ts'
import { maxBytes } from '../../views/attachments.ts'

/**
 * Loaded on first use (reading a picked, dropped or pasted file, or a thumbnail to draw), so the shell's chunk carries
 * neither the file reader nor this operation's schema. Picking itself is `HtmlFiles.pick`, a Command of the thread view.
 */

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

/** One thumbnail as a data URL, through the same operation agents and the CLI use: its answer is decoded by the contract. */
export const loadThumb = (client: KernelClient['Service'], uri: string) =>
  client
    .invoke(artifactsGet, { id: uri.slice('artifact:'.length), include: 'base64' })
    .pipe(Effect.map(found => (found.base64 === null ? '' : `data:${found.artifact.mediaType};base64,${found.base64}`)))
